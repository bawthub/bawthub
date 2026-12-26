import assert from "node:assert/strict";
import test from "node:test";
import { approvals, dispatchFailure, ops, pageInfo, resolutionNotice } from "./useGovernance";
import { previewPolicy } from "./usePolicyPreview";
import { ApiError } from "@/lib/apiClient";
import { api, type ApprovalRequest } from "@/lib/opsApi";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("server totals drive bounded pages; legacy len(page) totals are never trusted", () => {
  assert.deepEqual(pageInfo({ total: 121, limit: 50, offset: 50 }, 50, 50), { offset: 50, loaded: 50, total: 121, hasMore: true, partial: true });
  assert.equal(pageInfo({ total: 50 }, 0, 50).total, null);
  assert.equal(pageInfo({ total: 50 }, 0, 50).partial, true);
  assert.equal(pageInfo({ total: 12, limit: 50, offset: 0 }, 0, 12).partial, false);
});
test("operator Run uses dedicated endpoint with no client identity and retains invocation key on transport retry", async () => {
  const original = globalThis.fetch;
  const bodies: Record<string, unknown>[] = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/chat/ops/run");
    bodies.push(JSON.parse(String(init?.body)));
    if (bodies.length === 1) throw new TypeError("network lost after submit");
    return reply({ id: "job-123", state: "queued" }, 202);
  };
  try {
    const result = await ops.dispatch("a.restart", {}, "uuid-one");
    assert.equal(result.id, "job-123");
    assert.deepEqual(bodies[0], bodies[1]);
    assert.deepEqual(bodies[0], { operation: "a.restart", args: {}, idempotency_key: "uuid-one" });
    await ops.dispatch("a.restart", {}, "uuid-two");
    assert.notEqual(bodies[1].idempotency_key, bodies[2].idempotency_key);
  } finally { globalThis.fetch = original; }
});
test("HTTP200 failures and failed job outcomes do not become success", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => reply({ ok: false, detail: "Already rejected" });
    await assert.rejects(api("/anything"), /Already rejected/);
    globalThis.fetch = async () => reply({ id: "job-failed", state: "failed", error_text: "executor failed" });
    await assert.rejects(ops.dispatch("a", {}, "key"), /executor failed/);
    globalThis.fetch = async () => reply({ state: "queued" });
    await assert.rejects(ops.dispatch("a", {}, "key"), /no job id/);
  } finally { globalThis.fetch = original; }
});
test("admin resolution requests server continuation and selected operator", async () => {
  const original = globalThis.fetch;
  let sent: Record<string, unknown> = {};
  globalThis.fetch = async (_url, init) => { sent = JSON.parse(String(init?.body)); return reply({ ok: true, status: "denied", continuation_dispatched: true }); };
  try {
    const result = await approvals.resolve({ id: "r", bot_id: "bot" } as ApprovalRequest, "deny", "mary");
    assert.equal(sent.dispatch_continuation, true);
    assert.equal(sent.resolved_by, "mary");
    assert.match(resolutionNotice(result), /denied — continuation dispatched/);
    assert.match(resolutionNotice({ ok: true, status: "denied", result_is_error: true, execution_state: "skipped", server_dispatched: true, continuation_status: "queued" }), /denied — continuation queued/);
    assert.match(resolutionNotice({ ok: true, status: "approved", server_dispatched: true }), /continuation dispatched/);
    assert.match(resolutionNotice({ ok: true, already_resolved: true, status: "cancelled" }), /Already resolved.*cancelled/);
    // TASK-1220: an approved ops_run awaiting admission is a success with no result yet.
    assert.match(resolutionNotice({ ok: true, status: "approved", execution_state: "pending", awaiting_admission: true, continuation_status: "not_needed" }), /approved — waiting for the ops reconciler/);
    assert.throws(() => resolutionNotice({ ok: false }), /did not confirm/);
  } finally { globalThis.fetch = original; }
});
test("authoritative preview sends complete candidate policies and concrete backend", async () => {
  const original = globalThis.fetch;
  let sent: Record<string, unknown> = {};
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /tool-approval-policies\/preview$/);
    sent = JSON.parse(String(init?.body));
    return reply({ action: "deny", severity: "high", policy_id: "p", subject: "sudo" });
  };
  try {
    const result = await previewPolicy({ backend: "codex", tool_name: "Bash", tool_input: { command: "sudo" }, policies: [] });
    assert.equal(result.action, "deny");
    assert.deepEqual(sent.policies, []);
    assert.equal(sent.backend, "codex");
    assert.throws(() => previewPolicy({ backend: "*", tool_name: "Bash", tool_input: {} }), /concrete backend/);
  } finally { globalThis.fetch = original; }
});

test("an approval-card-only operation's 409 is stated plainly and offers no retry", async () => {
  const original = globalThis.fetch;
  const message = "this operation runs only through an approval card";
  globalThis.fetch = async () => reply({ detail: { code: "approval_required", message } }, 409);
  try {
    const error = await ops.dispatch("svc.reconcile", {}, "key").catch((e: unknown) => e);
    assert.ok(error instanceof ApiError);
    assert.deepEqual(dispatchFailure(error), { message: `Approval card required — nothing was started. ${message}`, canRetry: false });
  } finally { globalThis.fetch = original; }
  // Any other failure may have created a job: check Audit, and a new run stays possible.
  assert.deepEqual(dispatchFailure(new ApiError("busy", 409, { code: "idempotency_conflict", message: "busy" })),
    { message: "busy. Check Audit before starting a new run.", canRetry: true });
  assert.deepEqual(dispatchFailure("nope"), { message: "Dispatch failed. Check Audit before starting a new run.", canRetry: true });
});

test("dedicated Run sign-in and changed-baseline refusals retain their code without transport retries", async () => {
  const original = globalThis.fetch;
  try {
    for (const [status, body, code] of [
      [403, { error: "Sign in to run an operation", code: "sign_in_required" }, "sign_in_required"],
      [409, { detail: { message: "Production baseline changed", code: "production_baseline_changed" } }, "production_baseline_changed"],
    ] as const) {
      let count = 0;
      globalThis.fetch = async (url) => { assert.equal(url, "/api/chat/ops/run"); ++count; return reply(body, status); };
      await assert.rejects(ops.dispatch("bawthub.release-prod", {}, "stable-key"), (error: unknown) =>
        error instanceof ApiError && error.status === status && error.code === code);
      assert.equal(count, 1);
    }
  } finally { globalThis.fetch = original; }
});
