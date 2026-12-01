import assert from "node:assert/strict";
import test from "node:test";
import { cronDispatchClaim, dispatchClaim, dispatchFinish, DISPATCHABLE_STATUSES } from "./claims";

const sources = (g: unknown) => (g as { status: { in: string[] } }).status.in;

test("manual dispatch claims only open work", () => {
  const from = sources(dispatchClaim("t1", "bot").guard);
  assert.deepEqual([...from].sort(), [...DISPATCHABLE_STATUSES].sort());
  for (const closed of ["COMPLETED", "CANCELLED", "REVIEW", "BUG", "DELETED"]) {
    assert.ok(!from.includes(closed), `${closed} must not be dispatchable`);
  }
});

test("a human may dispatch a BUG task; a bot may not", () => {
  assert.ok(sources(dispatchClaim("t1", "bot", null, { allowBug: true }).guard).includes("BUG"));
  assert.ok(!sources(dispatchClaim("t1", "bot").guard).includes("BUG"));
});

test("cron claims only a queued, planned task", () => {
  assert.deepEqual(cronDispatchClaim("t1", "bot").guard, { status: "QUEUED", planned: true });
  assert.equal(cronDispatchClaim("t1", "bot").data.status, "IN_PROGRESS");
});

test("a late dispatch finish writes only while the claim still stands", () => {
  const finish = dispatchFinish("t1", "bot", "REVIEW", "done", "claim-123");
  assert.deepEqual(finish.guard, { status: "IN_PROGRESS", agentBotId: "bot", dispatchClaimId: "claim-123" });
  assert.throws(() => dispatchFinish("t1", "bot", "REVIEW", "done", ""), /nonempty/);
  assert.notEqual(dispatchClaim("t1", "bot").data.dispatchClaimId, dispatchClaim("t1", "bot").data.dispatchClaimId);
});
