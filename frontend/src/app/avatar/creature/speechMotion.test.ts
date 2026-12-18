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
  return { motion, chest, leftUpperArm };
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

test("native speech still accents a syllable", () => {
  const { motion, chest } = rig(false);
  motion.setState("talking");
  const camera = new THREE.PerspectiveCamera();
  for (let i = 0; i < 20; i++) motion.update({ camera, delta: 1 / 60, speaking: true, open: 1, energy: 1 });
  assert.ok(chest.rotation.x > 0.02);
  motion.dispose();
});
