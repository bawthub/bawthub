/** TASK-4930: what the user's message does to the speech queue. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { NULL_TAG } from "./outputArbiter";
import { rig } from "./outputArbiterRig";

test("TASK-4930: a sent message stops that chat's speech; what comes after it plays", async () => {
  const r = rig();
  r.arbiter.bindSocket("A", "snark");
  r.arbiter.bindSocket("B", "byte");
  r.arbiter.turnStart("A", "snark", "old");
  r.arbiter.audio("A", "old", r.page(1));
  r.arbiter.turnPending("A", "snark", "held");
  r.arbiter.turnStart("B", "byte", "other");
  r.arbiter.audio("B", "other", r.page(2));
  r.arbiter.bubbleEnd("B", "other");
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.turnId, "old");
  r.arbiter.cut("A");
  assert.equal(r.log.flushes, 1);
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.turnId, "other", "another chat's reply is kept");
  assert.deepEqual(r.arbiter.getState().queued, []);
  r.arbiter.done("B", "other");
  // The same turn, still at work, says something new.
  r.arbiter.turnStart("A", "snark", "old");
  r.arbiter.audio("A", "old", r.page(3));
  await r.settle();
  assert.notEqual(r.tagOf(3), NULL_TAG);
  assert.deepEqual(r.log.stops, [], "the server already stopped it");
});

test("TASK-4930: a stopped turn is read again after a new message, one that played out is not", async () => {
  const r = rig();
  r.arbiter.bindSocket("A", "snark");
  r.arbiter.turnStart("A", "snark", "stopped");
  r.arbiter.audio("A", "stopped", r.page(1));
  await r.settle();
  r.arbiter.skip();
  r.arbiter.turnStart("A", "snark", "played");
  r.arbiter.done("A", "played");
  await r.settle();
  r.arbiter.cut("A");
  for (const [turn, n] of [["played", 2], ["stopped", 3]] as const) {
    r.arbiter.turnStart("A", "snark", turn);
    r.arbiter.audio("A", turn, r.page(n));
    r.arbiter.done("A", turn);
    await r.settle();
  }
  assert.equal(r.tagOf(2), NULL_TAG);
  assert.notEqual(r.tagOf(3), NULL_TAG);
});
