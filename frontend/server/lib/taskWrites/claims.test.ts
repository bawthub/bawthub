import assert from "node:assert/strict";
import test from "node:test";
import { dispatchClaim, dispatchFinish, DISPATCHABLE_STATUSES } from "./claims";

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

test("a plan holds the card in PLANNING; feedback also takes back a card in review", () => {
  assert.equal(dispatchClaim("t1", "bot", null, { mode: "plan" }).data.status, "PLANNING");
  const review = dispatchClaim("t1", "bot", null, { mode: "review" });
  assert.equal(review.data.status, "IN_PROGRESS");
  for (const status of ["REVIEW", "NEEDS_USER"]) assert.ok(sources(review.guard).includes(status), status);
  assert.ok(!sources(review.guard).includes("COMPLETED"));
});

test("only an explicit reopen takes finished work back, and never a deleted card", () => {
  const from = sources(dispatchClaim("t1", "bot", null, { reopen: true }).guard);
  for (const closed of ["REVIEW", "NEEDS_USER", "COMPLETED", "CANCELLED"]) assert.ok(from.includes(closed), closed);
  assert.ok(!from.includes("DELETED") && !from.includes("BUG"));
});

test("a late dispatch finish writes only while the claim still stands", () => {
  const finish = dispatchFinish("t1", "bot", "REVIEW", "done", "claim-123");
  assert.deepEqual(finish.guard, { status: { in: ["IN_PROGRESS", "PLANNING"] }, agentBotId: "bot", dispatchClaimId: "claim-123" });
  assert.throws(() => dispatchFinish("t1", "bot", "REVIEW", "done", ""), /nonempty/);
  assert.notEqual(dispatchClaim("t1", "bot").data.dispatchClaimId, dispatchClaim("t1", "bot").data.dispatchClaimId);
});
