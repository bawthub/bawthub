import assert from "node:assert/strict";
import { test } from "node:test";
import type { VRM } from "@pixiv/three-vrm";
import * as THREE from "three";
import { HangingHands } from "./hangingHands";

const Z = new THREE.Vector3(0, 0, 1);

/** T-pose arms whose hands are modelled turned `rolled` rad at the wrist: the thumb side points forward at 0, down at 90°. */
function arms(rolled: number, fingers = true) {
  const root = new THREE.Group();
  const bones = new Map<string, THREE.Object3D>();
  const add = (name: string, parent: string | null, at: THREE.Vector3) => {
    const bone = new THREE.Object3D();
    bone.position.copy(at);
    (parent ? bones.get(parent)! : root).add(bone);
    bones.set(name, bone);
  };
  for (const [s, x] of [["left", 1], ["right", -1]] as const) {
    add(`${s}UpperArm`, null, new THREE.Vector3(0.2 * x, 1.4, 0));
    add(`${s}LowerArm`, `${s}UpperArm`, new THREE.Vector3(0.3 * x, 0, 0));
    add(`${s}Hand`, `${s}LowerArm`, new THREE.Vector3(0.3 * x, 0, 0));
    if (!fingers) continue;
    for (const [finger, side] of [["Index", 0.03], ["Middle", 0], ["Ring", -0.03]] as const) {
      add(`${s}${finger}Proximal`, `${s}Hand`, new THREE.Vector3(0.09 * x, -side * Math.sin(rolled), side * Math.cos(rolled)));
      for (const [seg, on] of [["Intermediate", "Proximal"], ["Distal", "Intermediate"]]) add(`${s}${finger}${seg}`, `${s}${finger}${on}`, new THREE.Vector3(0.03 * x, 0, 0));
    }
  }
  const vrm = { meta: { metaVersion: "1" }, scene: root, humanoid: { normalizedHumanBonesRoot: root, getNormalizedBoneNode: (n: string) => bones.get(n) ?? null } } as unknown as VRM;
  const hands = new HangingHands(vrm);
  const rest = hands.joints.map((j) => [j, j.quaternion.clone()] as const);
  return {
    bones,
    /** One frame with the arms `down` rad from the T-pose. */
    step: (down: number) => {
      for (const [s, x] of [["left", 1], ["right", -1]] as const) {
        bones.get(`${s}UpperArm`)!.quaternion.setFromAxisAngle(Z, -x * down);
        bones.get(`${s}LowerArm`)!.quaternion.identity();
        bones.get(`${s}Hand`)!.quaternion.identity();
      }
      for (const [j, q] of rest) j.quaternion.copy(q);
      hands.update();
      root.updateMatrixWorld(true);
    },
    /** How far the thumb side of a hand turns from forward toward the body (rad). */
    thumbIn: (s: "left" | "right") => {
      const p = (n: string) => bones.get(s + n)!.getWorldPosition(new THREE.Vector3());
      const v = p("IndexProximal").sub(p("RingProximal"));
      return Math.atan2(v.x * (s === "left" ? -1 : 1), v.z);
    },
    /** Where the fingertips point, against the knuckles. */
    tip: (s: "left" | "right") => {
      const p = (n: string) => bones.get(s + n)!.getWorldPosition(new THREE.Vector3());
      return p("MiddleDistal").sub(p("MiddleProximal")).normalize();
    },
  };
}
const DOWN = Math.PI / 2;

test("a creature's hanging hand turns its palm to the thigh and curls its fingers toward it (TASK-3942)", () => {
  const a = arms(1.03);
  a.step(DOWN);
  for (const s of ["left", "right"] as const) {
    assert.ok(Math.abs(a.thumbIn(s) - 0.55) < 0.02, `${s} thumb side is ${a.thumbIn(s)} rad in`);
    const tip = a.tip(s);
    assert.ok(tip.x * (s === "left" ? -1 : 1) > 0.05, `${s} fingers curl toward the thigh, got ${tip.toArray()}`);
    assert.ok(tip.y < -0.9);
  }
});

test("a hand modelled palm-to-thigh isn't turned (TASK-3942)", () => {
  const a = arms(0.2);
  a.step(DOWN);
  assert.ok(Math.abs(a.thumbIn("left") - 0.2) < 0.001);
});

test("a raised hand keeps its clip's pose, and lowering it never jumps (TASK-3942)", () => {
  const a = arms(1.03);
  a.step(0.3);
  for (const [name, bone] of a.bones) if (!name.endsWith("UpperArm")) assert.ok(bone.quaternion.angleTo(new THREE.Quaternion()) < 1e-6, name);
  let last = new THREE.Quaternion(), most = 0;
  for (let i = 0; i <= 90; i++) {
    a.step((i * DOWN) / 90);
    const now = a.bones.get("leftLowerArm")!.quaternion.clone();
    most = Math.max(most, now.angleTo(last));
    last = now;
  }
  assert.ok(most < 0.05, `turned ${most} rad in one degree of arm`);
});

test("hands without finger joints are left alone (TASK-3942)", () => {
  const a = arms(1.03, false);
  a.step(DOWN);
  assert.ok(a.bones.get("leftHand")!.quaternion.angleTo(new THREE.Quaternion()) < 1e-6);
});
