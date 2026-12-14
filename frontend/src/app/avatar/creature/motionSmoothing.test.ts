import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { closeLoop, smoothFrames } from "./motionData";

const X = new THREE.Vector3(1, 0, 0);

/** One bone rotating about X from 0 to `end` radians over `frames` frames, plus an optional one-frame spike. */
function track(frames: number, end: number, spike?: { at: number; rad: number }): Float32Array {
  const q = new Float32Array(frames * 4);
  const r = new THREE.Quaternion();
  for (let f = 0; f < frames; f++) {
    const a = (end * f) / (frames - 1) + (spike && spike.at === f ? spike.rad : 0);
    r.setFromAxisAngle(X, a).toArray(q, f * 4);
  }
  return q;
}

const at = (q: Float32Array, f: number) => new THREE.Quaternion().fromArray(q, f * 4);

test("closeLoop makes the last frame match the first and keeps the start untouched", () => {
  const frames = 60;
  const q = track(frames, 1.4);
  const before = at(q, 10);
  closeLoop(q, frames, 1, 30);
  assert.ok(at(q, 0).angleTo(at(q, frames - 1)) < 1e-3);
  assert.ok(at(q, 10).angleTo(before) < 1e-6);
  // No single step bigger than the clip's own pace plus the spread-out gap.
  let worst = 0;
  for (let f = 1; f < frames; f++) worst = Math.max(worst, at(q, f - 1).angleTo(at(q, f)));
  assert.ok(worst < 0.25, `worst step ${worst}`);
});

test("smoothFrames flattens a one-frame twitch", () => {
  const frames = 30;
  const q = track(frames, 0, { at: 15, rad: 0.16 });
  smoothFrames(q, frames, 1);
  const peak = at(q, 15).angleTo(new THREE.Quaternion());
  assert.ok(peak < 0.07, `peak ${peak}`);
});

test("smoothFrames gives listed bones extra passes only", () => {
  const frames = 30;
  const a = track(frames, 0, { at: 15, rad: 0.16 });
  const both = new Float32Array(frames * 8);
  for (let f = 0; f < frames; f++) for (let b = 0; b < 2; b++) both.set(a.subarray(f * 4, f * 4 + 4), (f * 2 + b) * 4);
  smoothFrames(both, frames, 2, [0, 2]);
  const peak = (b: number) => new THREE.Quaternion().fromArray(both, (15 * 2 + b) * 4).angleTo(new THREE.Quaternion());
  assert.ok(peak(1) < peak(0), `extra ${peak(1)} vs plain ${peak(0)}`);
});
