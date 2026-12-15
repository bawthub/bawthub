import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { FootPlanter, solveTwoBone } from "./footPlant";

/** A standing leg: hip at 0.9 m, knee at 0.5 m, ankle at 0.1 m, under a hips bone. */
function leg(scale = 1) {
  const root = new THREE.Object3D();
  const hips = new THREE.Object3D();
  hips.position.set(0.1, 0.1 + 0.8 * scale, 0);
  const upper = new THREE.Object3D();
  const lower = new THREE.Object3D();
  lower.position.set(0, -0.4 * scale, 0.01);
  const foot = new THREE.Object3D();
  foot.position.set(0, -0.4 * scale, -0.01);
  root.add(hips);
  hips.add(upper);
  upper.add(lower);
  lower.add(foot);
  root.updateMatrixWorld(true);
  return { root, hips, upper, lower, foot };
}

const world = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

test("two-bone IK reaches a target inside the leg's reach", () => {
  const { upper, lower, foot } = leg();
  for (const t of [new THREE.Vector3(0.15, 0.2, 0.05), new THREE.Vector3(0.05, 0.3, -0.05), new THREE.Vector3(0.1, 0.12, 0.1)]) {
    const miss = solveTwoBone(upper, lower, foot, t, new THREE.Vector3(0, 0, 1));
    assert.ok(miss < 1e-3, `missed ${t.toArray()} by ${miss}`);
  }
});

test("a planted foot stays put while the hips sway, then steps when the stance moves", () => {
  const { root, hips, upper, lower, foot } = leg();
  const planter = new FootPlanter(root, [{ upper, lower, foot }]);
  const pose = (dx: number) => {
    // The clip's pose: legs straight under hips that move dx sideways.
    hips.position.x = 0.1 + dx;
    upper.quaternion.identity();
    lower.quaternion.identity();
    foot.quaternion.identity();
    root.updateMatrixWorld(true);
  };
  pose(0);
  planter.update(1 / 60);
  const start = world(foot);
  for (let i = 1; i <= 60; i++) {
    pose(0.03 * Math.sin(i / 10)); // sway under the step threshold
    planter.update(1 / 60);
    const p = world(foot);
    assert.ok(Math.hypot(p.x - start.x, p.z - start.z) < 1e-3, `foot slid at frame ${i}`);
  }
  // The stance moves for good: the foot steps over and lands under the hips.
  for (let i = 0; i < 60; i++) {
    pose(0.12);
    planter.update(1 / 60);
  }
  assert.ok(Math.abs(world(foot).x - 0.22) < 2e-3, `foot ended at ${world(foot).x}`);
});

test("the step distance grows with the leg, so a long leg's idle sway doesn't shuffle", () => {
  // TASK-3254: a 1.6 m leg swaying 6 cm stayed under a fixed 4.5 cm step
  // threshold on the creatures' short legs but stepped on human-sized ones.
  const { root, hips, upper, lower, foot } = leg(2);
  const planter = new FootPlanter(root, [{ upper, lower, foot }]);
  const pose = (dx: number) => {
    hips.position.x = 0.1 + dx;
    upper.quaternion.identity();
    lower.quaternion.identity();
    foot.quaternion.identity();
    root.updateMatrixWorld(true);
  };
  pose(0);
  planter.update(1 / 60);
  const start = world(foot);
  for (let i = 1; i <= 120; i++) {
    pose(0.06 * Math.sin(i / 10));
    planter.update(1 / 60);
    const p = world(foot);
    assert.ok(Math.hypot(p.x - start.x, p.z - start.z) < 1e-3, `foot stepped at frame ${i}`);
    assert.ok(Math.abs(p.y - start.y) < 2e-3, `foot left the floor at frame ${i}`);
  }
});
