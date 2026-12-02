import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { OpsJob, QuiesceMember } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { queuedLabel } from "../chat/turns/queuedWaitReason";
import { activeOpsJobs, holdingJobForBot, operationLabel, operationPhase, operationSucceeded, operationTerminal, recentOpsOutcome, systemBannerLayers } from "./liveOpsJobs";

const now = Date.parse("2026-10-29T01:00:00Z");
function job(state: string, extra: Partial<OpsJob> = {}): OpsJob {
  return {
    id: state, operation: "service.restart-bridge", state, args: {}, terminal: false,
    submitted_at: "2026-10-29T00:59:00Z", finished_at: null, exit_code: null,
    error_text: null, ...extra,
  };
}

test("all active job phases stay visible; terminal flashes only briefly", () => {
  const active = ["queued", "quiescing", "dispatching", "accepted", "running"].map((state) => job(state));
  const fresh = job("succeeded", { terminal: true, finished_at: "2026-10-29T00:59:58Z" });
  const stale = job("failed", { terminal: true, finished_at: "2026-10-29T00:59:40Z" });
  assert.deepEqual(activeOpsJobs([...active, fresh, stale]).map((row) => row.state), active.map((row) => row.state));
  // A job finishing twelve seconds before an idle poll still flashes once
  // when observed; subsequent polls must not reset its brief flash.
  const delayed = job("succeeded", { id: "short-job", terminal: true, finished_at: new Date(now - 12000).toISOString() });
  const seen = new Set<string>();
  assert.equal(recentOpsOutcome([stale, delayed, fresh], seen)?.id, fresh.id);
  seen.add(fresh.id);
  assert.equal(recentOpsOutcome([delayed], seen)?.id, "short-job");
  seen.add(delayed.id);
  assert.equal(recentOpsOutcome([delayed], seen), null);
  assert.deepEqual(systemBannerLayers(true, true), ["freeze", "operation"]);
  assert.deepEqual(systemBannerLayers(false, false), []);
});

test("quiesce status labels the actual job, not an unrelated bot's turn", () => {
  const quiesce = job("quiescing", { quiesce: {
    scope: { bots: ["bot-a"] }, gate_id: 7, deadline_at: null, open_deadline_at: null, fence: null, receipt: {}, receipt_callback: null,
    phase: { name: "draining", since: null, drained: 1, total: 3, observed_at: null },
    members: [{ bot_id: "bot-a" } as QuiesceMember],
  } });
  assert.equal(operationPhase(quiesce), "waiting on 2 bot turns to finish");
  assert.equal(holdingJobForBot([quiesce], "bot-a")?.id, quiesce.id);
  assert.equal(holdingJobForBot([quiesce], "bot-b"), null);
  const allAgents = job("quiescing", { id: "all-agents", quiesce: { ...quiesce.quiesce!, scope: { all_agents: true }, members: [] } });
  assert.equal(holdingJobForBot([allAgents], "idle-bot")?.id, "all-agents");
  assert.equal(holdingJobForBot([quiesce, allAgents], "bot-a"), null); // overlapping scopes: no guessing
  const byBackend = job("quiescing", { id: "by-backend", quiesce: { ...quiesce.quiesce!, scope: { backends: ["claude-code"] }, members: [] } });
  assert.equal(holdingJobForBot([byBackend], "idle-bot", "claude-code")?.id, "by-backend");
  assert.equal(holdingJobForBot([byBackend], "idle-bot", "codex"), null);
  const label = queuedLabel({ kind: "system_hold", gate: "quiesce" }, "Bot A", operationLabel(quiesce.operation));
  assert.equal(label, "Queued · bridge restart in progress · sends when it finishes");
  assert.equal(queuedLabel({ kind: "turn_running", gate: null }, "Bot A"), "Queued · sends when Bot A's turn ends");
});

test("authoritative release lifecycle overrides generic parent runtime and keeps unfinished releases live", () => {
  for (const [state, label] of [
    ["queued", "queued"], ["preflight", "preflight"], ["dispatching", "dispatching build"],
    ["dispatching_build", "dispatching build"], ["building", "building"], ["build_partial", "partial build"],
    ["recovering", "recovering build"], ["build_complete", "build verified"],
    ["awaiting_deploy_approval", "awaiting deploy approval"], ["deploying", "deploying"],
  ]) {
    const row = job("succeeded", { terminal: true, release: { id: "r-1", state, terminal: false } });
    assert.equal(operationPhase(row), label);
    assert.equal(operationTerminal(row), false);
    assert.deepEqual(activeOpsJobs([row]), [row]);
    assert.equal(recentOpsOutcome([row], new Set()), null);
  }
  const failed = job("running", { release: { id: "r-1", state: "build_failed_safe", terminal: true, error_code: "bad_receipt" } });
  assert.equal(operationPhase(failed), "build failed safely");
  assert.equal(operationTerminal(failed), true);
  assert.equal(operationSucceeded(failed), false);
  assert.deepEqual(activeOpsJobs([failed]), []);
  assert.equal(operationSucceeded(job("running", { release: { id: "r-1", state: "deployed", terminal: true } })), true);
  assert.equal(operationSucceeded(job("succeeded", { release: { id: "r-1", state: "build_complete", terminal: false } })), false);
  const legacy = job("succeeded", { operation: "bawthub.release-prod", terminal: true });
  assert.equal(operationPhase(legacy), "succeeded");
  assert.equal(operationTerminal(legacy), true); // No blanket reinterpretation of older jobs.
  assert.deepEqual(activeOpsJobs([legacy]), []);
  assert.equal(operationPhase(job("running")), "restarting"); // Legacy jobs retain their actual dispatch phase.
});
