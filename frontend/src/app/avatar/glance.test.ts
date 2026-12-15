import assert from "node:assert/strict";
import { test } from "node:test";
import { GlanceController } from "./glance";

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
