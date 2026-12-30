/** TASK-4681: bubbles of text play in the order they arrived, across bots. */
import assert from "node:assert/strict";
import test from "node:test";
import { ARRIVAL_GAP_MS, NULL_TAG } from "./outputArbiter";
import { rig } from "./outputArbiterRig";

/** Two bots in split panes; each say() is one or more pages of a bubble, bubble() ends it. */
function panes() {
  const r = rig();
  r.arbiter.turnStart("A", "nyx", "t1");
  r.arbiter.turnStart("B", "nova", "t2");
  const turnOf = { A: "t1", B: "t2" } as const;
  const say = (socket: "A" | "B", ...pages: number[]) => { for (const n of pages) r.arbiter.audio(socket, turnOf[socket], r.page(n)); };
  const over = (socket: "A" | "B") => r.arbiter.bubbleEnd(socket, turnOf[socket]);
  /** Pages the speaker was given, in order. */
  const heard = () => r.log.decoded.filter((d) => d.tag !== NULL_TAG).map((d) => d.page);
  return { ...r, say, over, heard, speaking: () => r.arbiter.getState().speaking?.botId };
}

test("TASK-4681: a waiting bubble starts as soon as the one before it ends, its bot still working", async () => {
  const r = panes();
  r.say("A", 1);
  await r.settle();
  r.say("B", 11);
  r.arbiter.frame(r.tagOf(1)!, new Float32Array([1]));
  r.over("A");
  await r.settle();
  assert.deepEqual(r.heard(), [1], "still being heard");
  r.sinkDrained();
  r.arbiter.tick();
  await r.settle();
  assert.deepEqual(r.heard(), [1, 11]);
  assert.equal(r.speaking(), "nova");
  assert.deepEqual([r.log.stops, r.log.flushes], [[], 0]);
});

test("TASK-4681: bubbles that arrived while waiting interleave in arrival order, each heard once", async () => {
  const r = panes();
  r.say("A", 1);
  await r.settle();
  r.arbiter.frame(r.tagOf(1)!, new Float32Array([1])); // still being heard while the rest arrive
  r.over("A");
  r.say("B", 11, 12);
  r.over("B");
  r.say("A", 2, 3);
  r.over("A");
  r.say("B", 13);
  assert.deepEqual(r.heard(), [1]);
  r.sinkDrained();
  r.arbiter.tick();
  await r.settle();
  assert.deepEqual(r.heard(), [1, 11, 12, 2, 3, 13]);
  r.say("A", 4);
  r.arbiter.done("A", "t1");
  await r.settle();
  assert.equal(r.speaking(), "nova", "its bubble is not over");
  r.arbiter.done("B", "t2");
  await r.settle();
  assert.deepEqual(r.heard(), [1, 11, 12, 2, 3, 13, 4]);
  assert.equal(r.arbiter.getState().speaking, null);
  assert.deepEqual(r.log.stops, []);
});

test("TASK-4681: a pause inside a bubble never lets another bot in", async () => {
  const r = panes();
  r.say("A", 1);
  await r.settle();
  r.say("B", 11);
  for (let t = 0; t < ARRIVAL_GAP_MS - 1_000; t += 200) { r.advance(200); r.arbiter.tick(); }
  await r.settle();
  r.say("A", 2);
  r.over("A");
  await r.settle();
  assert.deepEqual(r.heard(), [1, 2, 11]);
});

test("TASK-4681: a bot that has said nothing yet doesn't hold up one that has", async () => {
  const r = panes();
  await r.settle();
  assert.equal(r.speaking(), "nyx");
  r.say("B", 11);
  await r.settle();
  assert.deepEqual(r.heard(), [11]);
  r.say("A", 1);
  r.over("B");
  await r.settle();
  assert.deepEqual(r.heard(), [11, 1]);
});

test("TASK-4681: a long backlog plays bubble by bubble, however old its pages are", async () => {
  const r = panes();
  r.say("A", 1);
  await r.settle();
  r.say("B", 11);
  r.over("B");
  r.say("B", 12);
  r.advance(ARRIVAL_GAP_MS - 1_000);
  r.over("A");
  await r.settle();
  r.advance(2_000);
  r.arbiter.tick();
  await r.settle();
  assert.deepEqual(r.heard(), [1, 11, 12]);
  assert.equal(r.speaking(), "nova", "its last bubble may still go on");
  assert.equal(r.log.flushes, 0);
});

test("TASK-4681: Skip between bubbles drops the rest of that reply only", async () => {
  const r = panes();
  r.say("A", 1);
  await r.settle();
  r.say("B", 11);
  r.over("B");
  r.say("A", 2);
  r.over("A");
  r.say("B", 12);
  r.arbiter.skip();
  await r.settle();
  assert.deepEqual(r.heard(), [1, 2, 11, 12]);
  r.arbiter.skipTurn("B|t2");
  r.say("B", 13);
  await r.settle();
  assert.equal(r.tagOf(13), NULL_TAG);
});

test("TASK-4681: the output that rested between bubbles is woken for the next one, not for a stopped reply", async () => {
  const r = panes();
  r.say("A", 1);
  await r.settle();
  r.say("B", 11);
  r.over("A");
  await r.settle();
  r.arbiter.done("B", "t2");
  await r.settle();
  r.arbiter.rest();
  assert.equal(r.log.rests, 1);
  assert.equal(r.arbiter.needsWake("A", "t1"), true);
  r.arbiter.turnStart("A", "nyx", "t1");
  assert.equal(r.arbiter.needsWake("A", "t1"), false);
  r.say("A", 2);
  await r.settle();
  assert.deepEqual(r.heard(), [1, 11, 2]);
  r.arbiter.mute("nyx");
  r.arbiter.rest();
  assert.equal(r.arbiter.needsWake("A", "t1"), false);
});
