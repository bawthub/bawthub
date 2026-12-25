import assert from "node:assert/strict";
import { test } from "node:test";
import { VRMLookAtBoneApplier, VRMLookAtExpressionApplier, VRMLookAtRangeMap, type VRM } from "@pixiv/three-vrm";
import { Object3D, Vector3 } from "three";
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

/** A bone applier on a head facing `front` whose eyes turn `sign` × pitch about X. */
function rig(front: number, sign: number) {
  const head = new Object3D();
  const eye = new Object3D();
  const norm = new Object3D();
  head.add(eye);
  const [hi, ho, vd, vu] = [new VRMLookAtRangeMap(15, 15), new VRMLookAtRangeMap(15, 15),
    new VRMLookAtRangeMap(5, 5), new VRMLookAtRangeMap(11, 11)];
  const applier = Object.assign(Object.create(VRMLookAtBoneApplier.prototype), {
    rangeMapHorizontalInner: hi, rangeMapHorizontalOuter: ho, rangeMapVerticalDown: vd, rangeMapVerticalUp: vu,
    // Rotating about +X turns a -Z front up and a +Z front down.
    applyYawPitch: (_yaw: number, pitch: number) => {
      eye.rotation.set(sign * pitch * Math.PI / 180, 0, 0);
      norm.rotation.set(pitch * Math.PI / 180, 0, 0);
    },
  }) as VRMLookAtBoneApplier;
  const humanoid = {
    getRawBoneNode: (n: string) => (n === "head" ? head : n === "leftEye" ? eye : null),
    getNormalizedBoneNode: (n: string) => (n === "leftEye" ? norm : null),
  };
  const vrm = { humanoid, lookAt: { applier, faceFront: new Vector3(0, 0, front) } } as unknown as VRM;
  return { vrm, applier, up: vu, down: vd, eye, norm };
}

test("tuneEyeRange keeps up/down limits when positive pitch turns the eyes up", () => {
  for (const [front, sign] of [[-1, 1], [1, -1]]) {
    const { vrm, applier, up, down } = rig(front, sign);
    tuneEyeRange(vrm);
    assert.equal(applier.rangeMapVerticalUp, up);
    assert.equal(applier.rangeMapVerticalDown, down);
  }
});

test("tuneEyeRange swaps up/down limits once when positive pitch turns the eyes down", () => {
  for (const [front, sign] of [[1, 1], [-1, -1]]) {
    const { vrm, applier, up, down } = rig(front, sign);
    tuneEyeRange(vrm);
    tuneEyeRange(vrm); // a second call must not swap back
    assert.equal(applier.rangeMapVerticalUp, down);
    assert.equal(applier.rangeMapVerticalDown, up);
    close(applier.rangeMapVerticalDown.map(20), 11); // looking up (negative pitch) now reaches 11°
    close(applier.rangeMapVerticalUp.map(20), 5);
  }
});

test("tuneEyeRange reports the model's own up and down reach, swapped or not", () => {
  for (const [front, sign] of [[1, 1], [-1, 1]]) {
    const { vrm } = rig(front, sign);
    for (let call = 0; call < 2; call++) {
      const { yaw, pitch } = tuneEyeRange(vrm);
      close(pitch.up, 11 * Math.PI / 180);
      close(pitch.down, 5 * Math.PI / 180);
      close(yaw.up, 15 * Math.PI / 180);
    }
  }
});

test("the direction check leaves raw and normalized eyes as they were, even after humanoid.update", () => {
  const { vrm, eye, norm } = rig(1, 1);
  eye.rotation.set(0.05, 0.02, 0);
  norm.rotation.set(-0.03, 0.01, 0);
  const raw0 = eye.quaternion.clone(), norm0 = norm.quaternion.clone();
  tuneEyeRange(vrm);
  assert.ok(eye.quaternion.angleTo(raw0) < 1e-6);
  assert.ok(norm.quaternion.angleTo(norm0) < 1e-6);
  eye.quaternion.copy(norm.quaternion); // what humanoid.update copies onto raw (identity rest here)
  assert.ok(eye.quaternion.angleTo(norm0) < 1e-6);
});
