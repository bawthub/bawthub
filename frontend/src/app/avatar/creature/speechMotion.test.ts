import assert from "node:assert/strict";
import { test } from "node:test";
import type { VRM } from "@pixiv/three-vrm";
import * as THREE from "three";
import { CreatureMotion } from "./CreatureMotion";

// A forward-bowed talk clip and an upright idle. Keep one arm track so
// the speech layer really plays even when its spine tracks are masked.
function rig(retargeted: boolean) {
  const scene = new THREE.Group();
  const hips = new THREE.Object3D(), chest = new THREE.Object3D(), leftUpperArm = new THREE.Object3D();
  scene.add(hips);
  hips.add(chest);
  chest.add(leftUpperArm);
  const nodes = new Map(Object.entries({ hips, chest, leftUpperArm }));
  const get = (name: string) => nodes.get(name) ?? null;
  const vrm = { scene, meta: { metaVersion: "1" }, humanoid: {
    rawRestPose: {}, normalizedHumanBonesRoot: scene, getRawBoneNode: get, getNormalizedBoneNode: get,
  } } as unknown as VRM;
  const rest = [0, 0, 0, 1];
  const pitch = (a: number) => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
  const clip = (name: string, angle: number) => {
    const frame = [...rest, ...pitch(angle), ...pitch(2 * angle)];
    const q = Int16Array.from(Array(61).fill(frame).flat(), x => Math.round(32767 * x));
    return { name, frames: 61, q: Buffer.from(q.buffer).toString("base64"), hips: Buffer.alloc(61 * 6).toString("base64") };
  };
  const motion = new CreatureMotion(vrm, {
    version: 3, fps: 30, bones: ["hips", "chest", "leftUpperArm"], bind: [...rest, ...rest, ...rest],
    clips: [clip("Idle_4", 0), clip("Stand_and_Chat", 0.3)],
  }, { retargeted });
  return { motion, chest, leftUpperArm, nodes, hips };
}

test("shared speech keeps the breathing pose through syllables and reply gestures", () => {
  const { motion, chest, leftUpperArm } = rig(true);
  const camera = new THREE.PerspectiveCamera();
  motion.setState("talking");
  let raised = false;
  for (let i = 0; i < 120; i++) {
    if (i === 70) assert.ok(motion.playGesture("Stand_and_Chat"));
    const open = i % 24 < 12 ? 1 : 0;
    motion.update({ camera, delta: 1 / 60, speaking: !!open, open, energy: open });
    assert.ok(Math.abs(chest.rotation.x) < 0.013, `chest pitch ${chest.rotation.x} at ${i}`);
    if (i < 70 && leftUpperArm.rotation.x > 0.05) raised = true;
  }
  assert.ok(raised);
  motion.dispose();
});

test("a low inside finger clears clothing without constraining a raised hand", () => {
  const { motion, nodes, hips, leftUpperArm } = rig(true);
  function add(parent: THREE.Object3D, name: string, x: number, y: number) {
    const bone = new THREE.Object3D();
    bone.position.set(x, y, 0);
    parent.add(bone);
    nodes.set(name, bone);
    return bone;
  }
  add(hips, "leftUpperLeg", 0.1, 0.8);
  add(hips, "rightUpperLeg", -0.1, 0.8);
  leftUpperArm.position.set(0.16, 1.2, 0);
  const hand = add(leftUpperArm, "leftHand", 0.07, -0.44);
  add(hand, "leftMiddleDistal", 0.02, -0.1);
  const finger = add(hand, "leftLittleDistal", -0.07, -0.09);
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 4;
  camera.updateMatrixWorld();
  motion.silhouette = { measured: true, at: () => 0.5, update: () => {} } as unknown as NonNullable<typeof motion.silhouette>;
  const frame = () => motion.update({ camera, delta: 1 / 60, speaking: false, open: 0, energy: 0 });
  frame();
  assert.ok(finger.getWorldPosition(new THREE.Vector3()).x > 0.2);
  hand.position.y = 0.1;
  frame();
  assert.ok(Math.abs(leftUpperArm.rotation.z) < 1e-4);
  motion.dispose();
});

test("native speech still accents a syllable", () => {
  const { motion, chest } = rig(false);
  motion.setState("talking");
  const camera = new THREE.PerspectiveCamera();
  for (let i = 0; i < 20; i++) motion.update({ camera, delta: 1 / 60, speaking: true, open: 1, energy: 1 });
  assert.ok(chest.rotation.x > 0.02);
  motion.dispose();
});
