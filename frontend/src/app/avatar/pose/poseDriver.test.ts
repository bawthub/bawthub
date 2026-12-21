import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { PoseDriver } from "./poseDriver";
import type { PoseAnimation, Quat } from "@/lib/avatarPoseAnimation";

/** A stand-in VRM with just the normalized bones the driver reads. */
function fakeVrm() {
  const nodes: Record<string, THREE.Object3D> = {};
  for (const b of ["hips", "spine", "head", "leftUpperArm"]) nodes[b] = new THREE.Object3D();
  const vrm = { humanoid: { getNormalizedBoneNode: (b: string) => nodes[b] ?? null } } as unknown as VRM;
  return { vrm, nodes };
}
const zTurn = (deg: number): Quat => {
  const h = (deg * Math.PI) / 360;
  return [0, 0, Math.sin(h), Math.cos(h)];
};
const angleZ = (o: THREE.Object3D) => THREE.MathUtils.radToDeg(2 * Math.atan2(o.quaternion.z, o.quaternion.w));
const near = (a: number, b: number, eps = 0.5) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

const wave: PoseAnimation = {
  name: "Wave", duration: 1, loop: false,
  keys: [{ t: 0, bones: { leftUpperArm: zTurn(0) } }, { t: 1, bones: { leftUpperArm: zTurn(80) } }],
};

test("editing freezes the hips where pose mode opened and keeps ring edits", () => {
  const { vrm, nodes } = fakeVrm();
  const d = new PoseDriver();
  d.bind(vrm);
  nodes.hips.position.set(0, 1, 0.2);
  d.startEditing();
  assert.ok(d.ownsBody);
  nodes.hips.position.set(5, 5, 5); // something else moved it
  nodes.head.quaternion.set(...zTurn(30)); // a ring drag
  d.apply(1 / 60);
  assert.deepEqual(nodes.hips.position.toArray(), [0, 1, 0.2]);
  near(angleZ(nodes.head), 30);
  d.resetJoint("head");
  near(angleZ(nodes.head), 0);
});

test("preview plays keyframes onto the joints and reports its end", () => {
  const { vrm, nodes } = fakeVrm();
  const d = new PoseDriver();
  d.bind(vrm);
  d.startEditing();
  let ended = false;
  const ticks: number[] = [];
  d.previewPlay(wave, 0, (t) => ticks.push(t), () => { ended = true; });
  for (let i = 0; i < 70; i++) d.apply(1 / 60);
  assert.ok(ended);
  assert.equal(d.previewing, false);
  near(angleZ(nodes.leftUpperArm), 80);
  near(ticks[ticks.length - 1], 1, 1e-9);
});

test("a saved animation blends in over her motion, ends once, then fades out", () => {
  const { vrm, nodes } = fakeVrm();
  const d = new PoseDriver();
  d.bind(vrm);
  d.setLibrary([wave]);
  assert.ok(d.has("Wave"));
  let done = 0;
  assert.ok(d.play("Wave", () => { done++; }));
  // Her own motion resets the arm to rest every frame before the driver applies.
  const frame = () => { nodes.leftUpperArm.quaternion.identity(); d.apply(0.1); };
  frame();
  const first = angleZ(nodes.leftUpperArm);
  assert.ok(first > 0 && first < 8, `starts faded: ${first}`); // weight 1/3 of an early pose
  for (let i = 0; i < 8; i++) frame(); // t = 0.9, full weight
  near(angleZ(nodes.leftUpperArm), 80 * 0.972, 1); // eased 90% of the way
  frame(); frame(); // past the end
  assert.equal(done, 1);
  for (let i = 0; i < 5; i++) frame();
  assert.equal(done, 1);
  assert.equal(d.active, false);
  near(angleZ(nodes.leftUpperArm), 0);
});

test("leaving pose mode hands the body back over a fade", () => {
  const { vrm, nodes } = fakeVrm();
  const d = new PoseDriver();
  d.bind(vrm);
  d.startEditing();
  nodes.head.quaternion.set(...zTurn(60));
  d.stopEditing();
  assert.equal(d.ownsBody, false);
  nodes.head.quaternion.identity();
  d.apply(0.1);
  const mid = angleZ(nodes.head);
  assert.ok(mid > 10 && mid < 60, `mid-fade: ${mid}`);
  for (let i = 0; i < 5; i++) { nodes.head.quaternion.identity(); d.apply(0.1); }
  near(angleZ(nodes.head), 0);
});

test("hips travel: dragged while editing, keyed, played back without stacking, faded out", () => {
  const { vrm, nodes } = fakeVrm();
  const root = new THREE.Object3D();
  root.add(nodes.hips);
  nodes.hips.position.set(0, 1, 0); // hip height 1
  const d = new PoseDriver();
  d.bind(vrm);
  d.startEditing();
  d.setHipsWorld(new THREE.Vector3(0.2, 0.7, 0));
  d.apply(1 / 60);
  assert.deepEqual(nodes.hips.position.toArray().map((v) => +v.toFixed(6)), [0.2, 0.7, 0]);
  const shift = d.captureHips();
  near(shift[1], -0.3, 1e-6);

  d.resetJoint("hips");
  assert.deepEqual(nodes.hips.position.toArray(), [0, 1, 0]);

  // Played outside pose mode over motion that doesn't touch the hips: no drift frame to frame.
  d.stopEditing();
  for (let i = 0; i < 10; i++) d.apply(0.1);
  const squat: PoseAnimation = { name: "Squat", duration: 1, loop: true, keys: [{ t: 0, bones: {}, hips: shift }] };
  d.setLibrary([squat]);
  d.play("Squat");
  for (let i = 0; i < 10; i++) {
    d.apply(0.1);
    // Full weight from the 3rd frame on, and it holds there (no flicker).
    if (i >= 2) near(nodes.hips.position.y, 0.7, 1e-6);
  }
  near(nodes.hips.position.x, 0.2, 1e-6);
  d.stop();
  for (let i = 0; i < 10; i++) d.apply(0.1);
  assert.equal(d.active, false);
  near(nodes.hips.position.y, 1, 1e-6);
  near(nodes.hips.position.x, 0, 1e-6);
});
