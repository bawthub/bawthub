import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { buildClips, sharedMotionPathsFor, type CreatureMotionFile } from "./motionData";

// TASK-3254: a motion file that records its source's rest pose plays on any
// humanoid VRM through normalized bones, whatever the target's raw bone axes.

const BONES = ["hips", "leftUpperArm"] as const;
const q = (axis: [number, number, number], deg: number) =>
  new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...axis).normalize(), (deg * Math.PI) / 180);

// Source rig: the arm bone's raw axes are turned 90° about Z (a Blender-style
// rig), bound in an A-pose 50° down from its T-pose rest.
const SRC_REST = { hips: new THREE.Quaternion(), leftUpperArm: q([0, 0, 1], 90) };
const SRC_BIND = { hips: new THREE.Quaternion(), leftUpperArm: q([0, 0, 1], -50).multiply(SRC_REST.leftUpperArm) };
// The clip raises the arm forward 30° from the T-pose, as a world rotation.
const T_DELTA = q([0, 1, 0], -30);
const ANIM_WORLD = T_DELTA.clone().multiply(SRC_REST.leftUpperArm);

function encode(values: number[]): string {
  const ints = Int16Array.from(values.map((v) => Math.round(v * 32767)));
  return Buffer.from(ints.buffer).toString("base64");
}

function motionFile(withRest: boolean): CreatureMotionFile {
  // Stored per bone: the world delta from bind, D = W_anim · bind⁻¹.
  const d = ANIM_WORLD.clone().multiply(SRC_BIND.leftUpperArm.clone().invert());
  const frame = [0, 0, 0, 1, d.x, d.y, d.z, d.w];
  return {
    version: 3,
    fps: 30,
    bones: [...BONES],
    bind: BONES.flatMap((b) => SRC_BIND[b].toArray()),
    ...(withRest ? { rest: BONES.flatMap((b) => SRC_REST[b].toArray()) } : {}),
    clips: [{ name: "Raise", frames: 3, q: encode([...frame, ...frame, ...frame]), hips: encode(Array(9).fill(0)) }],
  };
}

/** A two-bone stand-in for a three-vrm VRM, enough for buildClips. */
function fakeVrm(armRest: THREE.Quaternion, metaVersion: "0" | "1"): { vrm: VRM; armNorm: THREE.Object3D } {
  const scene = new THREE.Group();
  const hips = new THREE.Object3D();
  const arm = new THREE.Object3D();
  arm.quaternion.copy(armRest);
  scene.add(hips);
  hips.add(arm);
  const hipsNorm = new THREE.Object3D();
  hipsNorm.position.set(0, 1, 0);
  const armNorm = new THREE.Object3D();
  const raw = { hips, leftUpperArm: arm } as Record<string, THREE.Object3D>;
  const norm = { hips: hipsNorm, leftUpperArm: armNorm } as Record<string, THREE.Object3D>;
  const vrm = {
    scene,
    meta: { metaVersion },
    humanoid: {
      rawRestPose: { hips: { rotation: [0, 0, 0, 1] }, leftUpperArm: { rotation: armRest.toArray() } },
      getRawBoneNode: (b: string) => raw[b] ?? null,
      getNormalizedBoneNode: (b: string) => norm[b] ?? null,
    },
  } as unknown as VRM;
  return { vrm, armNorm };
}

function armTrack(file: CreatureMotionFile, vrm: VRM, armNorm: THREE.Object3D): THREE.Quaternion {
  const clip = buildClips(file, vrm).get("Raise")!.clip;
  const track = clip.tracks.find((t) => t.name === `${armNorm.uuid}.quaternion`)!;
  return new THREE.Quaternion().fromArray(track.values, 4);
}

function assertSameRotation(a: THREE.Quaternion, b: THREE.Quaternion): void {
  assert.ok(Math.abs(a.dot(b)) > 0.99999, `expected ${b.toArray()} got ${a.toArray()}`);
}

test("a file with the source rest plays the T-pose delta on a target with other raw bone axes", () => {
  const { vrm, armNorm } = fakeVrm(q([1, 0, 0], 37), "1");
  assertSameRotation(armTrack(motionFile(true), vrm, armNorm), T_DELTA);
});

test("on a VRM 0.x target the retargeted motion is turned to its facing", () => {
  const { vrm, armNorm } = fakeVrm(q([1, 0, 0], 37), "0");
  const want = new THREE.Quaternion(-T_DELTA.x, T_DELTA.y, -T_DELTA.z, T_DELTA.w);
  assertSameRotation(armTrack(motionFile(true), vrm, armNorm), want);
});

test("the source model itself gets the same motion with or without the rest in the file", () => {
  const { vrm, armNorm } = fakeVrm(SRC_REST.leftUpperArm, "1");
  assertSameRotation(armTrack(motionFile(true), vrm, armNorm), armTrack(motionFile(false), vrm, armNorm));
  assertSameRotation(armTrack(motionFile(true), vrm, armNorm), T_DELTA);
});

test("the shared motion files sit next to the models, creature motion first", () => {
  assert.deepEqual(sharedMotionPathsFor("/models/BawtHubWoman.vrm"), ["/models/motion/creature-humanoid.json", "/models/motion/humanoid.json"]);
  assert.deepEqual(sharedMotionPathsFor("/models/pack/Saylie.vrm"), ["/models/pack/motion/creature-humanoid.json", "/models/pack/motion/humanoid.json", "/models/motion/creature-humanoid.json"]);
  assert.deepEqual(sharedMotionPathsFor("/models/thing.glb"), []);
});
