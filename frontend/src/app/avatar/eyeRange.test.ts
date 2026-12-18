import assert from "node:assert/strict";
import { test } from "node:test";
import { VRMLookAtBoneApplier, VRMLookAtExpressionApplier, VRMLookAtRangeMap, type VRM } from "@pixiv/three-vrm";
import { tuneEyeRange } from "./eyeRange";

const maps = () => [new VRMLookAtRangeMap(90, 8), new VRMLookAtRangeMap(90, 12),
  new VRMLookAtRangeMap(90, 10), new VRMLookAtRangeMap(90, 10)] as const;

const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 0.005, `${actual} ≉ ${expected}`);

test("tuneEyeRange makes bone eyes turn 1:1 up to the model's own limit", () => {
  const [hi, ho, vd, vu] = maps();
  const applier = new VRMLookAtBoneApplier({ getRawBoneNode: () => null } as never, hi, ho, vd, vu);
  const vrm = { lookAt: { applier } } as unknown as VRM;
  tuneEyeRange(vrm);
  // 9° of residual look above the head limit: was ~1°, now the full 9°.
  close(vu.map(9), 9);
  close(vu.map(40), 10); // still capped at the model's limit
  close(hi.map(30), 8);
  close(ho.map(5), 5);
  tuneEyeRange(vrm);
  close(vd.map(4), 4);
});

test("tuneEyeRange leaves blendshape eyes as authored", () => {
  const [hi, ho, vd, vu] = maps();
  const applier = new VRMLookAtExpressionApplier({} as never, hi, ho, vd, vu);
  tuneEyeRange({ lookAt: { applier } } as unknown as VRM);
  assert.equal(vu.inputMaxValue, 90);
});
