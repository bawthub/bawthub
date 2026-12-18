import assert from "node:assert/strict";
import { test } from "node:test";
import { GlanceController, poseGaze } from "./glance";

test("a nod carries the eyes with it, without amplifying it, then returns to the lens", () => {
  for (const sign of [-1, 1]) {
    let head = 0, eyes = 0;
    for (const pose of [0.26, 0]) for (let i = 0; i < 60; i++) {
      const next = poseGaze(0, pose, head, 1 / 60, 0.58);
      assert.ok(pose ? next.eyes >= eyes : next.eyes <= eyes);
      assert.ok(next.eyes >= 0 && next.eyes < 0.26);
      assert.equal(poseGaze(0, sign * pose, sign * head, 1 / 60, 0.58).eyes, sign * next.eyes);
      ({ head, eyes } = next);
    }
    assert.ok(eyes < 0.00001);
  }
});

test("when the camera moves the eyes stay near the face axis, including at the head stop", () => {
  for (const camera of [0.45, -0.52, 1.1]) {
    let head = 0, eyes = 0;
    for (let i = 0; i < 60; i++) {
      ({ head, eyes } = poseGaze(camera, 0, head, 1 / 60, 0.58));
      assert.ok(Math.abs(head - eyes) < 0.096);
    }
    if (Math.abs(camera) < 0.58) assert.ok(Math.abs(eyes - camera) < 0.00001);
  }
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
