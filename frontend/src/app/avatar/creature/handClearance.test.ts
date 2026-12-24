import assert from "node:assert/strict";
import { test } from "node:test";
import type { VRM } from "@pixiv/three-vrm";
import * as THREE from "three";
import { HandClearance } from "./handClearance";

/** Arms hanging straight down beside two legs 0.1 m thick, each hand 0.04 m thick with a 0.03 m gap to the leg. */
function body() {
  const scene = new THREE.Group();
  const bones = new Map<string, THREE.Bone>();
  const add = (name: string, parent: string | null, x: number, y: number) => {
    const bone = new THREE.Bone();
    bone.position.set(x, y, 0);
    (parent ? bones.get(parent)! : scene).add(bone);
    bones.set(name, bone);
  };
  add("hips", null, 0, 0.8);
  for (const [s, x] of [["left", 1], ["right", -1]] as const) {
    add(`${s}UpperLeg`, "hips", 0.1 * x, 0);
    add(`${s}LowerLeg`, `${s}UpperLeg`, 0, -0.4);
    add(`${s}Foot`, `${s}LowerLeg`, 0, -0.35);
    add(`${s}UpperArm`, "hips", 0.2 * x, 0.6);
    add(`${s}Hand`, `${s}UpperArm`, 0, -0.65);
  }
  scene.updateMatrixWorld(true);
  const list = [...bones.values()], at: number[] = [], index: number[] = [], weight: number[] = [];
  const tube = (name: string, radius: number, length: number) => {
    const c = bones.get(name)!.getWorldPosition(new THREE.Vector3());
    for (let y = 0; y <= length; y += 0.01) for (let a = 0; a < 16; a++) {
      at.push(c.x + radius * Math.cos((a * Math.PI) / 8), c.y - y, c.z + radius * Math.sin((a * Math.PI) / 8));
      index.push(list.indexOf(bones.get(name)!), 0, 0, 0);
      weight.push(1, 0, 0, 0);
    }
  };
  for (const s of ["left", "right"]) { tube(`${s}UpperLeg`, 0.05, 0.4); tube(`${s}LowerLeg`, 0.05, 0.35); tube(`${s}Hand`, 0.02, 0.1); }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(at, 3));
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(index, 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weight, 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  scene.add(mesh);
  mesh.bind(new THREE.Skeleton(list));
  const get = (name: string) => bones.get(name) ?? null;
  const vrm = { scene, humanoid: { normalizedHumanBonesRoot: scene, getRawBoneNode: get, getNormalizedBoneNode: get } } as unknown as VRM;
  const room = new HandClearance(vrm);
  const arms = ["left", "right"].map((s) => get(`${s}UpperArm`)!);
  return {
    legs: { left: get("leftUpperLeg")!, right: get("rightUpperLeg")! },
    /** One frame: the clip writes the arms, then the clearance runs. Returns each arm's swing (rad). */
    step: (pose = new THREE.Quaternion()) => {
      arms.forEach((a) => a.quaternion.copy(pose));
      room.update(1 / 30);
      return arms.map((a) => a.quaternion.angleTo(pose));
    },
    /** Smallest distance between the hand's axis and the leg's, minus both radii. */
    gap: (s: "left" | "right") => {
      scene.updateMatrixWorld(true);
      const p = (n: string, y = 0) => get(n)!.localToWorld(new THREE.Vector3(0, y, 0));
      const leg = new THREE.Line3(p(`${s}UpperLeg`), p(`${s}LowerLeg`));
      return Math.min(...[0, -0.05, -0.1].map((y) => { const h = p(`${s}Hand`, y); return leg.closestPointToPoint(h, true, new THREE.Vector3()).distanceTo(h); })) - 0.07;
    },
  };
}

test("a creature's hanging hand swings clear of a leg that comes up under it, and only that hand (TASK-3942)", () => {
  const b = body();
  assert.deepEqual(b.step(), [0, 0]);
  assert.ok(b.gap("left") > 0.02);
  // The idle swings the left leg out over about a second.
  let last = 0, fastest = 0;
  for (let i = 1; i <= 60; i++) {
    b.legs.left.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.4 * Math.min(1, i / 30));
    const [left, right] = b.step();
    fastest = Math.max(fastest, Math.abs(left - last) * 30);
    last = left;
    assert.equal(right, 0);
  }
  assert.ok(last > 0.05, `the arm swung only ${last} rad`);
  assert.ok(b.gap("left") > -0.005, `the hand is ${-b.gap("left")} m into the leg`);
  assert.ok(fastest <= 1.21, `the arm swung at ${fastest} rad/s`);
  // The leg goes back: the arm settles where the clip has it.
  b.legs.left.quaternion.identity();
  for (let i = 0; i < 150; i++) last = b.step()[0];
  assert.ok(last < 0.001);
});

test("a raised hand is left alone (TASK-3942)", () => {
  const b = body();
  b.legs.left.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.4);
  const up = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -1.5);
  assert.deepEqual(b.step(up), [0, 0]);
});
