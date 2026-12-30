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

/** Two legs under one hips bone, posed bent and bowed like the shared idle on a human (TASK-3502). */
function bowedPair() {
  const root = new THREE.Object3D();
  const hips = new THREE.Object3D();
  hips.position.set(0, 0.9, 0);
  root.add(hips);
  const legs = ([0.12, -0.12] as const).map((x) => {
    const upper = new THREE.Object3D();
    upper.position.set(x, 0, 0);
    const lower = new THREE.Object3D();
    lower.position.set(0, -0.4, 0);
    const foot = new THREE.Object3D();
    foot.position.set(0, -0.4, 0);
    hips.add(upper);
    upper.add(lower);
    lower.add(foot);
    return { upper, lower, foot, out: Math.sign(x) };
  });
  const pose = (load = 0) => {
    // The clip: knees bent ~30° and swung out sideways, feet narrower than the
    // hips. The weight shift rolls the pelvis down on the free side.
    hips.position.set(0, 0.86, 0);
    hips.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), load * 0.06);
    for (const l of legs) {
      l.upper.quaternion.setFromEuler(new THREE.Euler(-0.3, 0, l.out * 0.16));
      l.lower.quaternion.setFromEuler(new THREE.Euler(0.55, 0, -l.out * 0.3));
      l.foot.quaternion.identity();
    }
    root.updateMatrixWorld(true);
  };
  return { root, hips, legs, pose };
}

function kneeBend(l: { upper: THREE.Object3D; lower: THREE.Object3D; foot: THREE.Object3D }): number {
  const a = world(l.upper), b = world(l.lower), c = world(l.foot);
  return 180 - THREE.MathUtils.radToDeg(a.clone().sub(b).angleTo(c.clone().sub(b)));
}

test("upright stance straightens bowed knees over planted feet and shifts the weight", () => {
  const { root, hips, legs, pose } = bowedPair();
  const planter = new FootPlanter(root, legs, { pelvis: hips, forward: new THREE.Vector3(0, 0, 1) });
  pose();
  planter.update(1 / 60);
  const feet = legs.map((l) => world(l.foot));
  const run = (load: number) => {
    for (let i = 0; i < 120; i++) {
      pose(load);
      planter.update(1 / 60, load);
      legs.forEach((l, j) => assert.ok(world(l.foot).distanceTo(feet[j]) < 2e-3, `foot ${j} moved ${world(l.foot).distanceTo(feet[j])} at load ${load}`));
    }
  };
  run(0);
  for (const l of legs) {
    const bend = kneeBend(l);
    assert.ok(bend > 4 && bend < 10, `neutral knee bend ${bend}`);
    // The knee tracks the toes (forward), not out over the hip.
    const k = world(l.lower), h = world(l.upper), f = world(l.foot);
    const lineX = h.x + ((f.x - h.x) * (h.y - k.y)) / (h.y - f.y);
    assert.ok(Math.abs(k.x - lineX) < 5e-3, `knee ${k.x} off the hip-ankle line ${lineX}`);
    assert.ok(k.z > h.z, "knee bends forward");
  }
  const centre = world(hips).x;
  run(1);
  assert.ok(world(hips).x > centre + 0.05, `pelvis slid ${world(hips).x - centre} toward the loaded leg`);
  const [loaded, free] = legs.map(kneeBend);
  assert.ok(loaded > 1 && loaded < 5, `loaded leg stays soft, not locked: ${loaded}`);
  assert.ok(free > loaded + 5, `free knee softens: ${free} vs ${loaded}`);
});

test("without the upright stance the clip's knee plane is kept (creatures)", () => {
  const { root, legs, pose } = bowedPair();
  const planter = new FootPlanter(root, legs);
  pose();
  planter.update(1 / 60);
  pose();
  planter.update(1 / 60);
  assert.ok(kneeBend(legs[0]) > 20, "creature legs keep their crouch");
});

test("squared feet stay down while a clip shuffles to another spot and back (TASK-4608)", () => {
  const moved = (square?: number) => {
    const { root, hips, legs, pose } = bowedPair();
    const planter = new FootPlanter(root, legs, { pelvis: hips, forward: new THREE.Vector3(0, 0, 1), square });
    const at = (dx: number) => {
      pose();
      // The clip's legs carry both feet dx to the side.
      for (const l of legs) l.upper.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), dx));
      planter.update(1 / 60);
      return legs.map((l) => world(l.foot));
    };
    at(0);
    const start = at(0);
    let far = 0;
    for (const dx of [0.2, 0]) for (let i = 0; i < 120; i++) at(dx).forEach((p, j) => { far = Math.max(far, p.distanceTo(start[j])); });
    return far;
  };
  assert.ok(moved() > 0.1, `the clip's own shuffle steps ${moved()} m`);
  assert.ok(moved(0.7) < 2e-3, `squared feet moved ${moved(0.7)} m`);
});
