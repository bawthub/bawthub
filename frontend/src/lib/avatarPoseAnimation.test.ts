import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePoseAnimation, retimeKey, sampleHips, samplePose, slerp, withKey, type PoseKey, type Quat } from "./avatarPoseAnimation";

const I: Quat = [0, 0, 0, 1];
/** A turn of `deg` degrees about Z. */
const zTurn = (deg: number): Quat => {
  const h = (deg * Math.PI) / 360;
  return [0, 0, Math.sin(h), Math.cos(h)];
};
const angleZ = (q: Quat) => (2 * Math.atan2(q[2], q[3]) * 180) / Math.PI;
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test("slerp takes the short way and hits both ends", () => {
  near(angleZ(slerp(I, zTurn(90), 0)), 0);
  near(angleZ(slerp(I, zTurn(90), 1)), 90);
  near(angleZ(slerp(I, zTurn(90), 0.5)), 45);
  // The same rotation with its sign flipped is not a 360° spin.
  const flipped = zTurn(90).map((v) => -v) as Quat;
  near(Math.abs(angleZ(slerp(I, flipped, 0.5))), 45);
});

test("samplePose eases between keys and holds outside them", () => {
  const keys: PoseKey[] = [{ t: 1, bones: { head: I } }, { t: 2, bones: { head: zTurn(60) } }];
  const anim = { duration: 3, loop: false, keys };
  near(angleZ(samplePose(anim, 0).head), 0);
  near(angleZ(samplePose(anim, 1.5).head), 30);
  // Eased: a quarter of the way in time is less than a quarter of the turn.
  assert.ok(angleZ(samplePose(anim, 1.25).head) < 15);
  near(angleZ(samplePose(anim, 2.5).head), 60);
});

test("a looping animation carries the last pose back to the first", () => {
  const keys: PoseKey[] = [{ t: 0, bones: { head: I } }, { t: 1, bones: { head: zTurn(60) } }];
  const anim = { duration: 2, loop: true, keys };
  near(angleZ(samplePose(anim, 1.5).head), 30);
  near(angleZ(samplePose(anim, 2).head), 0);
  near(angleZ(samplePose(anim, 2.5).head), 30); // wraps into the next cycle
});

test("a bone a key leaves out blends from rest", () => {
  const keys: PoseKey[] = [{ t: 0, bones: {} }, { t: 1, bones: { neck: zTurn(40) } }];
  near(angleZ(samplePose({ duration: 1, loop: false, keys }, 0.5).neck), 20);
});

test("withKey replaces a key in the same slot and keeps time order", () => {
  let keys = withKey([], 1, { head: I });
  keys = withKey(keys, 0.5, { head: I });
  keys = withKey(keys, 1.01, { head: zTurn(10) });
  assert.deepEqual(keys.map((k) => k.t), [0.5, 1.01]);
  near(angleZ(keys[1].bones.head), 10);
});

test("retimeKey clamps to the animation and reorders", () => {
  const keys: PoseKey[] = [{ t: 0, bones: {} }, { t: 1, bones: { head: I } }];
  assert.deepEqual(retimeKey(keys, 0, 2, 1.5).map((k) => k.t), [1, 1.5]);
  assert.deepEqual(retimeKey(keys, 1, -1, 1.5).map((k) => k.t), [0, 0]);
});

test("parsePoseAnimation cleans a good animation and refuses bad ones", () => {
  const good = parsePoseAnimation({ name: "  Wave ", duration: 2, loop: true, keys: [{ t: 1, bones: { head: [0, 0, 2, 0] } }, { t: 0, bones: {} }] });
  assert.ok(typeof good !== "string");
  assert.equal(good.name, "Wave");
  assert.deepEqual(good.keys.map((k) => k.t), [0, 1]);
  assert.deepEqual(good.keys[1].bones.head, [0, 0, 1, 0]); // normalized
  assert.equal(typeof parsePoseAnimation({ name: "", duration: 1, keys: [{ t: 0, bones: {} }] }), "string");
  assert.equal(typeof parsePoseAnimation({ name: "x", duration: 1, keys: [] }), "string");
  assert.equal(typeof parsePoseAnimation({ name: "x", duration: 1, keys: [{ t: 2, bones: {} }] }), "string");
  assert.equal(typeof parsePoseAnimation({ name: "x", duration: 1, keys: [{ t: 0, bones: { leftThumbProximal: I } }] }), "string");
  assert.equal(typeof parsePoseAnimation({ name: "x", duration: 1, keys: [{ t: 0, bones: { head: [0, 0, 1] } }] }), "string");
});

test("hips travel: old keys load without it, new keys sample and validate it", () => {
  const old = parsePoseAnimation({ name: "Old", duration: 1, keys: [{ t: 0, bones: { head: I } }] });
  assert.ok(typeof old !== "string");
  assert.equal(old.keys[0].hips, undefined);
  assert.equal(sampleHips(old, 0.5), null);

  const moved = parsePoseAnimation({ name: "Squat", duration: 2, keys: [{ t: 0, bones: {} }, { t: 2, bones: {}, hips: [0, -0.4, 0.2] }] });
  assert.ok(typeof moved !== "string");
  const mid = sampleHips(moved, 1)!;
  near(mid[1], -0.2, 1e-9);
  near(mid[2], 0.1, 1e-9);
  assert.deepEqual(sampleHips(moved, 5), [0, -0.4, 0.2]);

  assert.equal(typeof parsePoseAnimation({ name: "x", duration: 1, keys: [{ t: 0, bones: {}, hips: [0, 0] }] }), "string");
  assert.equal(typeof parsePoseAnimation({ name: "x", duration: 1, keys: [{ t: 0, bones: {}, hips: [0, 9, 0] }] }), "string");

  assert.equal(withKey([], 0, {}, [0, 0, 0])[0].hips, undefined, "no travel stores nothing");
  assert.deepEqual(withKey([], 0, {}, [0.1, 0, 0])[0].hips, [0.1, 0, 0]);
});
