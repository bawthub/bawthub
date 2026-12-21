import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { bodyAxes, moveChain, movesHips, solveChain, solveTwoBone } from "./poseIk";
import type { PoseBone } from "@/lib/avatarPoseAnimation";

/** shoulder → upper arm (0.3 m) → forearm (0.25 m) → hand, under a turned, scaled root. */
function arm(bent = true) {
  const root = new THREE.Object3D();
  root.position.set(0.2, 1.1, -0.3);
  root.rotation.set(0.2, 0.7, -0.1);
  root.scale.setScalar(1.4);
  const upper = new THREE.Object3D(), lower = new THREE.Object3D(), hand = new THREE.Object3D();
  root.add(upper); upper.add(lower); lower.add(hand);
  lower.position.set(0.3, 0, 0);
  hand.position.set(0.25, 0, 0);
  if (bent) lower.rotation.set(0, 0.6, 0);
  hand.rotation.set(0.3, -0.2, 0.4);
  root.updateMatrixWorld(true);
  return { root, upper, lower, hand };
}

const world = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
const worldQ = (o: THREE.Object3D) => o.getWorldQuaternion(new THREE.Quaternion());
const HINT = new THREE.Vector3(0, 1, 0);

test("solveTwoBone puts the hand on a reachable target, keeping bone lengths and the hand's world angle", () => {
  const { upper, lower, hand } = arm();
  const la = world(upper).distanceTo(world(lower)), lb = world(lower).distanceTo(world(hand));
  const handQ = worldQ(hand);
  const targets = [
    world(upper).add(new THREE.Vector3(0.2, -0.3, 0.25)),
    world(upper).add(new THREE.Vector3(-0.1, 0.4, 0.1)),
    world(upper).add(new THREE.Vector3(0.05, -0.05, -0.3)),
  ];
  for (const target of targets) {
    solveTwoBone(upper, lower, hand, target, HINT);
    assert.ok(world(hand).distanceTo(target) < 1e-4);
    assert.ok(Math.abs(world(upper).distanceTo(world(lower)) - la) < 1e-5);
    assert.ok(Math.abs(world(lower).distanceTo(world(hand)) - lb) < 1e-5);
    assert.ok(Math.abs(Math.abs(worldQ(hand).dot(handQ)) - 1) < 1e-5);
  }
});

test("solveTwoBone points a straight-out limb at an out-of-reach target", () => {
  const { upper, lower, hand } = arm();
  const far = world(upper).add(new THREE.Vector3(3, -1, 2));
  solveTwoBone(upper, lower, hand, far, HINT);
  const dir = far.clone().sub(world(upper)).normalize();
  assert.ok(world(hand).sub(world(upper)).normalize().dot(dir) > 0.999);
  assert.ok(world(lower).sub(world(upper)).normalize().dot(dir) > 0.999);
});

test("solveTwoBone bends a straight limb around the hint to reach a nearer target", () => {
  const { upper, lower, hand } = arm(false);
  const target = world(upper).lerp(world(hand), 0.6);
  solveTwoBone(upper, lower, hand, target, HINT);
  assert.ok(world(hand).distanceTo(target) < 1e-4);
  assert.ok(Number.isFinite(lower.quaternion.w));
});

test("moveChain: an elbow turns the upper arm, the head bends the torso down to the hips", () => {
  const all = () => true;
  assert.deepEqual(moveChain("rightLowerArm", all), ["rightUpperArm"]);
  assert.deepEqual(moveChain("leftUpperArm", all), ["leftShoulder"]);
  assert.deepEqual(moveChain("leftLowerLeg", all), ["leftUpperLeg"]);
  assert.deepEqual(moveChain("head", all), ["neck", "upperChest", "chest", "spine"]);
  // A model without an upper chest skips it.
  assert.deepEqual(moveChain("head", (b: PoseBone) => b !== "upperChest"), ["neck", "chest", "spine"]);
  assert.deepEqual(moveChain("leftShoulder", all), ["upperChest", "chest", "spine"]);
  assert.ok(movesHips("hips") && movesHips("spine") && movesHips("rightUpperLeg") && !movesHips("chest"));
});

test("solveChain carries a joint to a reachable spot, bone lengths kept, its world angle kept", () => {
  // spine → chest → neck → head, stacked up, under a turned root.
  const root = new THREE.Object3D();
  root.rotation.set(0.1, 0.5, 0);
  const spine = new THREE.Object3D(), chest = new THREE.Object3D(), neck = new THREE.Object3D(), head = new THREE.Object3D();
  root.add(spine); spine.add(chest); chest.add(neck); neck.add(head);
  chest.position.set(0, 0.2, 0); neck.position.set(0, 0.25, 0); head.position.set(0, 0.1, 0);
  root.updateMatrixWorld(true);
  const lens = [world(spine).distanceTo(world(chest)), world(chest).distanceTo(world(neck)), world(neck).distanceTo(world(head))];
  const headQ = worldQ(head);
  const target = world(head).add(new THREE.Vector3(0.12, -0.05, 0.08));
  solveChain([neck, chest, spine], head, target);
  assert.ok(world(head).distanceTo(target) < 1e-3, `head ${world(head).distanceTo(target)} from target`);
  const after = [world(spine).distanceTo(world(chest)), world(chest).distanceTo(world(neck)), world(neck).distanceTo(world(head))];
  after.forEach((l, i) => assert.ok(Math.abs(l - lens[i]) < 1e-5));
  assert.ok(Math.abs(Math.abs(worldQ(head).dot(headQ)) - 1) < 1e-5);
  // The bend is shared: the spine turned too, not only the neck.
  assert.ok(Math.abs(spine.quaternion.w) < 0.99999);
});

test("solveChain with one bone swings it to aim at the spot", () => {
  const { upper, lower } = arm();
  const la = world(upper).distanceTo(world(lower));
  const target = world(upper).add(new THREE.Vector3(0, -1, 0.5).normalize().multiplyScalar(la));
  solveChain([upper], lower, target);
  assert.ok(world(lower).distanceTo(target) < 1e-4);
});

/** A rig root with hips and two upper legs, her left at +X in rest pose. */
function hipsRig() {
  const root = new THREE.Object3D();
  const hips = new THREE.Object3D();
  const l = new THREE.Object3D();
  const r = new THREE.Object3D();
  l.position.set(0.1, -0.05, 0);
  r.position.set(-0.1, -0.05, 0);
  hips.position.set(0, 1, 0);
  hips.add(l, r);
  root.add(hips);
  const joints = new Map<PoseBone, THREE.Object3D>([["hips", hips], ["leftUpperLeg", l], ["rightUpperLeg", r]]);
  return { root, hips, joints };
}

test("body axes follow her hips when she is posed turned", () => {
  for (const deg of [0, 90, 180, -45]) {
    const { root, hips, joints } = hipsRig();
    hips.rotation.y = THREE.MathUtils.degToRad(deg);
    root.updateMatrixWorld(true);
    const want = new THREE.Vector3(1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), hips.rotation.y);
    const { left, up, forward } = bodyAxes(joints, root);
    assert.ok(left.dot(want) > 0.9999, `left at ${deg}°`);
    assert.ok(up.y > 0.9999, `up at ${deg}°`);
    assert.ok(forward.dot(new THREE.Vector3().crossVectors(want, up)) > 0.9999, `forward at ${deg}°`);
  }
});

test("body axes stay level when her hips are tilted", () => {
  const { root, hips, joints } = hipsRig();
  hips.rotation.z = 0.4;
  root.updateMatrixWorld(true);
  const { left } = bodyAxes(joints, root);
  assert.ok(Math.abs(left.y) < 1e-6 && left.x > 0.9999);
});

test("body axes fall back to the rig's rest direction when her hips are stacked", () => {
  const { root, hips, joints } = hipsRig();
  hips.rotation.z = Math.PI / 2;
  root.rotation.y = Math.PI;
  root.updateMatrixWorld(true);
  assert.ok(bodyAxes(joints, root).left.x < -0.9999);
});
