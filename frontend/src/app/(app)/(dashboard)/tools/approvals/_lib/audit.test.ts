import assert from "node:assert/strict";
import test from "node:test";

import { auditActors, buildAuditTimeline, filterAudit, requestRunFailed } from "./audit";
import type { ApprovalRequest, OpsJob } from "@/lib/opsApi";

const req = (over: Partial<ApprovalRequest>): ApprovalRequest => ({
  id: "r1",
  created_at: "2026-09-06T21:00:00Z",
  bot_id: "snark",
  tool_name: "ops_run",
  subject: "operation=llm-bawt.restart-aux args={}",
  label: null,
  severity: "medium",
  prompt: "",
  status: "approved",
  policy_id: "seed-ops-run-require-approval",
  backend: "claude-code",
  turn_id: null,
  resolved_at: "2026-09-06T21:01:00Z",
  resolved_by: "operator",
  execution_state: "succeeded",
  execution_error: null,
  result_is_error: false,
  ...over,
});

const job = (over: Partial<OpsJob>): OpsJob => ({
  id: "j1",
  operation: "llm-bawt.restart-aux",
  state: "succeeded",
  args: {},
  exit_code: 0,
  error_text: null,
  submitted_at: "2026-09-06T21:01:02Z",
  finished_at: "2026-09-06T21:01:20Z",
  terminal: true,
  caller: { bot_id: "snark" },
  approval_request_id: "r1",
  ...over,
});

test("a job absorbs the approval it came from", () => {
  const entries = buildAuditTimeline([req({})], [job({})]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, "run");
  assert.equal(entries[0].resolvedBy, "operator");
  assert.equal(entries[0].request?.id, "r1");
  assert.equal(entries[0].outcome, "succeeded");
});

test("an unpaired decision and an unpaired run both stand alone", () => {
  const entries = buildAuditTimeline(
    [req({ id: "denied", status: "denied", resolved_at: "2026-09-06T20:00:00Z" })],
    [job({ id: "direct", approval_request_id: null, caller: { user_id: "operator" } })],
  );
  assert.equal(entries.length, 2);
  assert.deepEqual(
    entries.map((e) => e.kind),
    ["run", "decision"],
  );
  assert.equal(entries[0].actor, "operator");
  assert.equal(entries[1].outcome, "denied");
});

// The whole point of the audit tab: an approved call whose script then failed
// must not read as a success just because the tap was a yes.
test("an approved request whose run failed is not reported as approved", () => {
  const r = req({ execution_state: "failed", execution_error: "boom", result_is_error: true });
  assert.equal(requestRunFailed(r), true);
  const entries = buildAuditTimeline([r], []);
  assert.equal(entries[0].outcome, "run failed");
  assert.equal(entries[0].tone, "bad");
  assert.equal(entries[0].error, "boom");
});

test("automatic policy decisions remain distinct from human resolutions and runs", () => {
  const entries = buildAuditTimeline([req({ status: "denied", resolved_by: "mary", result_is_error: true, execution_state: "skipped" })], [], [
    { id: "auto", action: "allow", bot_id: "bot", tool_name: "Bash", subject: "pwd", created_at: "2026-09-06T22:00:00Z" },
  ]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].kind, "policy_evaluation");
  assert.equal(entries[1].outcome, "denied");
  assert.equal(entries[1].resolvedBy, "mary");
  assert.equal(filterAudit(entries, { kind: "policy_evaluation" }).length, 1);
});

test("direct-run caller is the recorded operator, never an invented bot", () => {
  const entries = buildAuditTimeline([], [job({ caller: { user_id: "mary", bot_id: null }, approval_request_id: null })]);
  assert.equal(entries[0].actor, "mary");
});

test("a nonzero exit code is shown, not swallowed by the state", () => {
  const entries = buildAuditTimeline([], [job({ state: "failed", exit_code: 137, approval_request_id: null })]);
  assert.equal(entries[0].outcome, "failed (exit 137)");
  assert.equal(entries[0].tone, "bad");
});

test("the timeline is newest first and undated rows sort last", () => {
  const entries = buildAuditTimeline(
    [
      req({ id: "a", resolved_at: "2026-09-06T10:00:00Z" }),
      req({ id: "b", resolved_at: "2026-09-06T12:00:00Z" }),
      req({ id: "c", resolved_at: null, created_at: null }),
    ],
    [],
  );
  assert.deepEqual(
    entries.map((e) => e.request?.id),
    ["b", "a", "c"],
  );
});

test("filters narrow by kind, actor, problems and free text", () => {
  const entries = buildAuditTimeline(
    [
      req({ id: "ok" }),
      req({ id: "bad", status: "denied", bot_id: "loopy", subject: "git push --force", tool_name: "Bash" }),
    ],
    [job({ approval_request_id: "ok" })],
  );
  assert.equal(filterAudit(entries, { kind: "run" }).length, 1);
  assert.equal(filterAudit(entries, { kind: "decision" }).length, 1);
  assert.equal(filterAudit(entries, { actor: "loopy" }).length, 1);
  assert.equal(filterAudit(entries, { problemsOnly: true }).length, 1);
  assert.equal(filterAudit(entries, { query: "force" }).length, 1);
  assert.equal(filterAudit(entries, { query: "nothing here" }).length, 0);
  assert.deepEqual(auditActors(entries), ["loopy", "snark"]);
});

test("TASK-1609: a grant holder's decision names the bot and its reason; a person's does not", () => {
  const entries = buildAuditTimeline(
    [
      req({ id: "held", resolved_by: "bot:gavel", resolved_via: "bot_grant", resolved_by_bot: "gavel", resolution_message: "routine restart" }),
      req({ id: "person", resolved_by: "operator", resolved_via: "user", resolved_by_bot: null }),
    ],
    [job({ id: "j-held", approval_request_id: "held" })],
  );
  const run = entries.find((e) => e.id === "job:j-held");
  assert.equal(run?.resolvedByBot, "gavel");
  assert.equal(run?.resolutionMessage, "routine restart");
  const person = entries.find((e) => e.id === "req:person");
  assert.equal(person?.resolvedByBot, null);
  assert.equal(person?.resolvedBy, "operator");
});

test("a lost job is a problem, so 'Problems only' keeps it", () => {
  const entries = buildAuditTimeline([], [job({ id: "lost", state: "lost", approval_request_id: null })]);
  assert.equal(entries[0].tone, "bad");
  assert.equal(filterAudit(entries, { problemsOnly: true }).length, 1);
});

test("an MCP decision with no bot or user is labelled the app", () => {
  const entries = buildAuditTimeline([], [], [{ id: "d1", source: "mcp", bot_id: null, user_id: null, tool_name: "ops_run", action: "require_approval" }]);
  assert.equal(entries[0].actor, "app");
});
