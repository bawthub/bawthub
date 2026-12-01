import assert from "node:assert/strict";
import test from "node:test";
import { TOSS_LEAD, planFade, planToss, tossKeyframes } from "./campusToss";

const A = { x: 100, y: 300 };
const B = { x: 420, y: 180 };
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test("the plane launches from the sender after the wind-up and ends on the receiver", () => {
  const plan = planToss(A, B);
  const first = plan.frames[0];
  const last = plan.frames[plan.frames.length - 1];
  assert.deepEqual([first.t, first.x, first.y, first.o], [0, A.x, A.y, 0]);
  assert.equal(last.t, plan.total);
  near(last.x, B.x);
  near(last.y, B.y);
  assert.equal(last.o, 0);
  assert.deepEqual(plan.beats[0], { kind: "launch", at: TOSS_LEAD, x: A.x, y: A.y });
  const caught = plan.beats[plan.beats.length - 1];
  assert.deepEqual([caught.kind, caught.x, caught.y], ["catch", B.x, B.y]);
  // Times only move forward, and every value is finite.
  for (let i = 1; i < plan.frames.length; i++) assert.ok(plan.frames[i].t > plan.frames[i - 1].t);
  for (const f of plan.frames) for (const v of Object.values(f)) assert.ok(Number.isFinite(v));
});

test("the message rises above both heads on the way", () => {
  const plan = planToss(A, B);
  assert.ok(Math.min(...plan.frames.map((f) => f.y)) < Math.min(A.y, B.y) - 20);
});

test("the plane loops once on a long flight, never on a short hop", () => {
  assert.equal(planToss(A, B).beats.filter((b) => b.kind === "loop").length, 1);
  assert.equal(planToss(A, { x: 160, y: 300 }).beats.filter((b) => b.kind === "loop").length, 0);
});

test("leftward flights are mirrored instead of flying upside down", () => {
  const plan = planToss(B, A);
  assert.equal(plan.dir, -1);
  assert.match(String(tossKeyframes(plan)[10].transform), /scale\(-1, 1\)/);
  for (const f of plan.frames.filter((f) => f.t > TOSS_LEAD + 30 && f.t < TOSS_LEAD + 120)) assert.ok(Math.abs(f.rot) < 90);
});

test("reduced motion never travels: it fades at the sender, then at the receiver", () => {
  const plan = planFade(A, B);
  for (const f of plan.frames) assert.ok(f.x === A.x || f.x === B.x);
  const jump = plan.frames.findIndex((f) => f.x === B.x);
  assert.equal(plan.frames[jump - 1].o, 0);
  assert.equal(plan.frames[jump].o, 0);
});

test("keyframes animate only transform and opacity, from offset 0 to 1", () => {
  const frames = tossKeyframes(planToss(A, B));
  assert.equal(frames[0].offset, 0);
  assert.equal(frames[frames.length - 1].offset, 1);
  for (const k of frames) assert.deepEqual(Object.keys(k).sort(), ["offset", "opacity", "transform"]);
});
