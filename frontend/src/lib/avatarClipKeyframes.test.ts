import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clipToKeys, quatAngle, type SampledClip, type Vec3 } from "./avatarClipKeyframes";
import { samplePose, type Quat } from "./avatarPoseAnimation";

const rotX = (a: number): Quat => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];

function clip(angleAt: (t: number) => number, frames = 121, fps = 30, hipsAt?: (t: number) => Vec3): SampledClip {
  const times = Array.from({ length: frames }, (_, f) => f / fps);
  return {
    times,
    poses: times.map((t) => ({ leftHand: rotX(angleAt(t)) })),
    ...(hipsAt ? { hips: times.map(hipsAt) } : {}),
  };
}

describe("clipToKeys", () => {
  it("keeps only the ends for steady motion", () => {
    assert.equal(clipToKeys(clip((t) => 0.3 * t)).length, 2);
  });

  it("adds a key where the motion turns and plays back within tolerance", () => {
    const c = clip((t) => (t < 2 ? 0.5 * t : 1 - 0.5 * (t - 2)));
    const keys = clipToKeys(c, { angle: 0.01, position: 0.01 });
    assert.ok(keys.length >= 3);
    assert.ok(keys.length < 10);
    assert.ok(keys.some((k) => Math.abs(k.t - 2) < 0.05));
    const anim = { duration: 4, loop: false, interp: "linear" as const, keys };
    for (let f = 0; f < c.times.length; f++) {
      assert.ok(quatAngle(samplePose(anim, c.times[f]).leftHand, c.poses[f].leftHand) <= 0.0101);
    }
  });

  it("keys a hips move even when joints hold still", () => {
    const keys = clipToKeys(clip(() => 0, 121, 30, (t) => [t < 2 ? 0.05 * t : 0.1 - 0.05 * (t - 2), 1, 0]));
    assert.ok(keys.length >= 3);
    assert.deepEqual(keys[0].hips, [0, 1, 0]);
  });

  it("respects the key budget", () => {
    assert.equal(clipToKeys(clip((t) => Math.sin(t * 20)), { angle: 0.001, position: 0.01 }, 8).length, 8);
  });
});
