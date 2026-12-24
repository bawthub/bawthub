import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import type { BodySilhouette, SkinVertex } from "./bodySilhouette";
import { fitSlope, HipRest, onHipPose } from "./hipRest";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const SIDES = ["left", "right"] as const;

/** Thigh joints one unit apart; a waist that widens into the hip between 0.6 and 1 up. */
const bodyOut = (y: number) => 0.35 - 0.28 * THREE.MathUtils.clamp((y - 0.6) / 0.4, 0, 1);

/** A body and two arms whose hands hover out at the waist, elbows winged. `facing` -1 is a VRM 0 model. */
function rig(facing: 1 | -1) {
  const root = new THREE.Object3D(), bones: Record<string, THREE.Object3D> = {};
  const add = (name: string, parent: THREE.Object3D, world: THREE.Vector3) => {
    const o = (bones[name] = new THREE.Object3D());
    parent.add(o);
    parent.updateWorldMatrix(true, false);
    o.position.copy(parent.worldToLocal(world));
    return o;
  };
  const hips = add("hips", root, V(0, 6, 0));
  const skin: Record<"left" | "right", SkinVertex[]> = { left: [], right: [] };
  for (const s of SIDES) {
    const side = (s === "left" ? 1 : -1) * facing;
    const at = (out: number, up: number, ahead: number) => V(side * (0.5 + out), 6 + up, ahead * facing);
    add(`${s}UpperLeg`, hips, at(0, 0, 0));
    const lower = add(`${s}LowerArm`, add(`${s}UpperArm`, hips, at(0.2, 2.5, -0.1)), at(1.1, 1.7, -0.5));
    const hand = add(`${s}Hand`, lower, at(0.45, 1.15, 0));
    add(`${s}IndexProximal`, hand, at(0.25, 1.2, 0.42));
    add(`${s}LittleProximal`, hand, at(0.35, 1, 0.42));
    const pos: number[] = [];
    for (let y = 0.05; y < 1.9; y += 0.1) for (let z = -0.4; z < 0.6; z += 0.1) pos.push(side * (0.5 + bodyOut(y)), y, z * facing);
    const g = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    // Skinned to the pelvis: a plain mesh under it reads the same way.
    const mesh = new THREE.Mesh(g) as unknown as THREE.SkinnedMesh;
    hips.add(mesh);
    for (let index = 0; index < pos.length / 3; index++) skin[s].push({ mesh, index });
  }
  root.updateWorldMatrix(true, true);
  const rest = new Map(Object.values(bones).map((o) => [o, o.quaternion.clone()]));
  const vrm = { humanoid: { normalizedHumanBonesRoot: root, getNormalizedBoneNode: (n: string) => bones[n] ?? null, getRawBoneNode: (n: string) => bones[n] ?? null, update() {} } } as unknown as VRM;
  const hip = new HipRest(vrm, V(0, 0, facing));
  const sil = { scans: 1, outermost: (s: "left" | "right") => skin[s] } as unknown as BodySilhouette;
  /** The middle of a palm, in the pelvis's frame: out from its thigh joint, up, forward. */
  const palm = (s: "left" | "right") => {
    const p = [`${s}IndexProximal`, `${s}LittleProximal`].reduce((v, n) => v.add(bones[n].getWorldPosition(V(0, 0, 0)).multiplyScalar(0.25)), bones[`${s}Hand`].getWorldPosition(V(0, 0, 0)).multiplyScalar(0.5));
    hips.worldToLocal(p);
    return V(p.x * (s === "left" ? 1 : -1) * facing - 0.5, p.y, p.z * facing);
  };
  const frame = (dt = 1 / 60, active = true) => {
    for (const [o, q] of rest) if (o !== hips) o.quaternion.copy(q);
    root.updateWorldMatrix(true, true);
    hip.note(1, dt, active);
    hip.apply(sil, 1);
    root.updateWorldMatrix(true, true);
  };
  return { hip, hips, palm, frame };
}

for (const facing of [1, -1] as const) test(`both palms land on the body's own hip and stay there as the pelvis moves (facing ${facing})`, () => {
  const { hip, hips, palm, frame } = rig(facing);
  const before = palm("left").x - bodyOut(palm("left").y);
  assert.ok(before > 0.2, `the clip's hand hovers: ${before}`);
  for (let i = 0; i < 60; i++) frame();
  assert.deepEqual({ ...hip.weight }, { left: 1, right: 1 });
  for (let i = 0; i < 120; i++) {
    hips.rotation.z = 0.25 * Math.sin(i / 20);
    hips.position.x = 0.4 * Math.sin(i / 20);
    frame();
    for (const s of SIDES) {
      const p = palm(s);
      assert.ok(Math.abs(p.y - 0.8) < 0.1, `on the slope of the hip: ${p.y}`);
      const gap = p.x - bodyOut(p.y);
      assert.ok(gap > 0 && gap < 0.16, `${s} palm rests on the skin, frame ${i}: ${gap}`);
    }
  }
});

test("a hand eases onto the hip and off it without a jump", () => {
  const { palm, frame } = rig(1);
  let last = palm("right");
  for (let i = 0; i < 160; i++) {
    frame(1 / 60, i < 80);
    const p = palm("right");
    assert.ok(p.distanceTo(last) < 0.04, `frame ${i}: ${p.distanceTo(last)}`);
    last = p;
  }
  assert.ok(last.x - bodyOut(last.y) > 0.2, "back where the clip holds it");
});

test("only a still hand at belt height beside the body, elbow out, is on the hip", () => {
  const hip = V(0.4, 1.05, 0.1);
  assert.equal(onHipPose(hip, 1.2, 0), 1);
  assert.equal(onHipPose(V(0.4, 0.2, 0.1), 1.2, 0), 0, "hanging");
  assert.equal(onHipPose(V(0.4, 2.2, 0.1), 1.2, 0), 0, "raised");
  assert.equal(onHipPose(V(0.4, 1.05, 0.8), 1.2, 0), 0, "held out in front");
  assert.equal(onHipPose(V(-0.3, 1.05, -0.3), 1.2, 0), 0, "behind the back");
  assert.equal(onHipPose(hip, 0.4, 0), 0, "elbow in");
  assert.equal(onHipPose(hip, 1.2, 3), 0, "passing by");
});

test("the slope rests on the highest point of the skin under the palm", () => {
  const pts = [0.6, 0.7, 0.8, 0.9, 1].flatMap((y) => [-0.1, 0.1, 0.3].map((z) => V(1 - 0.5 * y - 0.2 * z, y, z)));
  const flat = fitSlope(pts, 0.8, 0.1)!;
  assert.ok(Math.abs(flat.up + 0.5) < 1e-3 && Math.abs(flat.along + 0.2) < 1e-3 && Math.abs(flat.at - 0.58) < 1e-3);
  assert.ok(fitSlope([...pts, V(0.65, 0.8, 0.1)], 0.8, 0.1)!.at > 0.64);
  assert.equal(fitSlope(pts.slice(0, 3), 0.8, 0.1), null);
});
