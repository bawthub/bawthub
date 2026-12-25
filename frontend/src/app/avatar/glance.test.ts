import assert from "node:assert/strict";
import { test } from "node:test";
import { GlanceController, poseHead } from "./glance";

const REACH = { down: 0.09, up: 0.19 };
const settle = (camera: number, stray: number, glance: number, limit = 0.74) => {
  let head = 0;
  for (let i = 0; i < 120; i++) head = poseHead(camera, stray, glance, head, 1 / 60, limit, REACH);
  return head;
};

test("however far a clip carries the head, the eyes can still reach the camera", () => {
  for (const camera of [0, 0.3, -0.3]) for (const stray of [-0.7, -0.1, 0.05, 0.1, 0.7]) {
    const off = settle(camera, stray, 0) - camera;
    assert.equal(Math.sign(off), Math.sign(stray), "the head still goes with the clip");
    assert.ok(off < REACH.down && off > -REACH.up, `${stray} leaves the head ${off} off`);
  }
  // A small movement comes through nearly whole.
  assert.ok(settle(0, -0.03, 0) < -0.028);
});

test("in a look-away the eyes lead, and the head takes what they can't reach", () => {
  // Within reach: the head turns its share, the eyes the rest.
  assert.ok(Math.abs(settle(0, 0, 0.1) - 0.04) < 0.001);
  assert.ok(Math.abs(settle(0, 0, 0.25) - 0.1) < 0.001);
  // Past reach the head covers the remainder, so the eyes land on the target.
  const down = settle(0, 0, -0.4);
  assert.ok(down < -0.16 && -0.4 - down >= -REACH.up);
  // A head the clip already turned that way gives the glance room to show.
  assert.ok(Math.abs(settle(0, 0.5, 0.25) - 0.1) < 0.001);
  assert.ok(Math.abs(settle(0, 0, 0)) < 1e-6, "and it comes back to the camera");
});

test("the head stops at its limit", () => {
  assert.ok(Math.abs(settle(1.2, 0, 0) - 0.74) < 1e-6);
  assert.ok(Math.abs(settle(-1.2, 0, 0) + 0.74) < 1e-6);
});

function seq(vals: number[]): () => number {
  let i = 0;
  return () => vals[i++ % vals.length];
}

test("GlanceController holds eye contact, glances down, then returns with a blink", () => {
  const g = new GlanceController(seq([0.5]), 0);
  assert.equal(g.update(1, false).amount, 0);
  let peak = 0;
  let blinked = false;
  let back = false;
  for (let t = 1; t < 12; t += 1 / 60) {
    const o = g.update(t, false);
    peak = Math.max(peak, o.pitch);
    if (o.blink > 0.5) blinked = true;
    if (peak > 0 && o.amount === 0) {
      back = true;
      break;
    }
  }
  assert.ok(peak > 0.2);
  assert.ok(blinked);
  assert.ok(back);
});

test("GlanceController never snaps: amount changes smoothly frame to frame", () => {
  const g = new GlanceController(Math.random, 0);
  let prev = 0;
  for (let t = 0; t < 120; t += 1 / 60) {
    const a = g.update(t, t % 30 < 15).amount;
    assert.ok(Math.abs(a - prev) < 0.06);
    prev = a;
  }
});

test("a body turn carries the face with it, a little ahead, then it settles back on the viewer", async () => {
  const { BodyFollow } = await import("./glance");
  const f = new BodyFollow();
  const dt = 1 / 60;
  f.update(0.2, dt);
  // Turn 0.4 rad over half a second.
  let peak = 0;
  for (let i = 1; i <= 30; i++) peak = Math.max(peak, f.update(0.2 + (0.4 * i) / 30, dt));
  assert.ok(peak > 0.3, `follows most of the turn (${peak})`);
  assert.ok(f.speed > 0.3, "turn speed is reported");
  // Body holds still: the face drifts back to the camera.
  for (let i = 0; i < 60 * 6; i++) f.update(0.6, dt);
  assert.ok(Math.abs(f.offset) < 0.02, `settles (${f.offset})`);
  assert.ok(Math.abs(f.speed) < 0.01);
  // Across ±π it stays continuous.
  const w = new BodyFollow();
  w.update(Math.PI - 0.05, dt);
  assert.ok(Math.abs(w.update(-Math.PI + 0.05, dt)) < 0.35);
});
