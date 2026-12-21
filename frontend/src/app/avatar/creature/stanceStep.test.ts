import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { planSteps, stepProgress, stepTarget, StanceStepper, STEP_MIN, type Stance } from "./stanceStep";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const LEG = 0.8;
/** Hip joints over feet 20 cm apart; feet and hips shifted by the given offsets. */
function stance(left: [number, number], right: [number, number], hips: [number, number] = [0, 0]): Stance {
  return {
    feet: [v(0.1 + left[0], 0, left[1]), v(-0.1 + right[0], 0, right[1])],
    hips: [v(0.1 + hips[0], LEG, hips[1]), v(-0.1 + hips[0], LEG, hips[1])],
  };
}

test("a foot that barely moves settles in place instead of stepping", () => {
  const plan = planSteps(stance([0, 0], [0, 0]), stance([0, STEP_MIN * LEG * 0.9], [0.01, 0]), LEG);
  assert.deepEqual(plan.map((s) => s.window), [null, null]);
});

test("one relocating foot steps while the other stays planted", () => {
  const from = stance([0, 0], [0, 0]), to = stance([0, 0], [0, -0.3], [0, -0.1]);
  const plan = planSteps(from, to, LEG);
  assert.equal(plan[0].window, null);
  assert.ok(plan[1].window);
  const out = new THREE.Vector3();
  let peak = 0;
  for (let u = 0; u <= 1.0001; u += 0.01) {
    stepTarget(plan[1], u, u, from.feet[1], to.feet[1], out);
    peak = Math.max(peak, out.y);
    assert.ok(out.y >= -1e-9, "never below the floor");
  }
  assert.ok(peak > 0.02 && peak <= 0.08 * LEG, `lift ${peak}`);
  assert.ok(stepTarget(plan[1], 0, 0, from.feet[1], to.feet[1], out).equals(from.feet[1]));
  assert.ok(stepTarget(plan[1], 1, 1, from.feet[1], to.feet[1], out).distanceTo(to.feet[1]) < 1e-9);
});

test("a settling foot holds still while the other foot is in the air", () => {
  const from = stance([0, 0], [0, 0]), to = stance([0.02, 0.02], [0, -0.3], [0, -0.1]);
  const plan = planSteps(from, to, LEG);
  const [a, b] = plan[1].window!;
  assert.deepEqual(plan[0].hold, [a, b]);
  const out = new THREE.Vector3();
  const at = (u: number) => stepTarget(plan[0], u, u, from.feet[0], to.feet[0], new THREE.Vector3());
  const lifted = at(a);
  for (let u = a; u <= b; u += 0.01) assert.ok(at(u).distanceTo(lifted) < 1e-9, `support moved at ${u}`);
  // Its turn (which `place` blends by the same progress) holds as well, so it doesn't rock.
  const held = stepProgress(plan[0], a, a);
  for (let u = a; u <= b; u += 0.01) assert.ok(Math.abs(stepProgress(plan[0], u, u) - held) < 1e-9, `support turned at ${u}`);
  assert.ok(stepTarget(plan[0], 0, 0, from.feet[0], to.feet[0], out).equals(from.feet[0]));
  assert.ok(stepTarget(plan[0], 1, 1, from.feet[0], to.feet[0], out).distanceTo(to.feet[0]) < 1e-9);
  // With no step at all, both feet still settle together with the blend.
  const still = planSteps(from, stance([0.02, 0.02], [0.01, 0]), LEG);
  assert.equal(still[0].hold, undefined);
});

test("when both feet relocate they take turns, never both in the air", () => {
  const plan = planSteps(stance([0, 0], [0, 0]), stance([0, 0.12], [0, -0.3], [0, -0.05]), LEG);
  const [a, b] = plan.map((s) => s.window!);
  assert.ok(a && b);
  assert.ok(a[1] <= b[0] || b[1] <= a[0], `${a} overlaps ${b}`);
});

test("the order keeps each leg in reach as the hips travel", () => {
  // Arriving at a stance with the right foot far back: that foot lands last,
  // once the hips have moved back over it.
  const into = planSteps(stance([0, 0], [0, 0]), stance([0, 0.08], [0, -0.35], [0, -0.12]), LEG);
  assert.ok(into[1].window![0] > into[0].window![0], "far foot steps second on the way in");
  // Leaving it, the foot stranded far back steps first.
  const out = planSteps(stance([0, 0.08], [0, -0.35], [0, -0.12]), stance([0, 0], [0, 0]), LEG);
  assert.ok(out[1].window![0] < out[0].window![0], "far foot steps first on the way out");
});

/** A two-legged rig: hips → upper → lower → foot, legs straight down. */
function rig() {
  const root = new THREE.Object3D();
  const hips = new THREE.Object3D();
  hips.position.set(0, LEG, 0);
  root.add(hips);
  const legs = ([0.1, -0.1] as const).map((x) => {
    const upper = new THREE.Object3D(), lower = new THREE.Object3D(), foot = new THREE.Object3D();
    upper.position.set(x, 0, 0);
    lower.position.set(0, -LEG / 2, 0.001); // a hair forward so the knee plane is defined
    foot.position.set(0, -LEG / 2, -0.001);
    hips.add(upper);
    upper.add(lower);
    lower.add(foot);
    return { upper, lower, foot };
  }) as [{ upper: THREE.Object3D; lower: THREE.Object3D; foot: THREE.Object3D }, { upper: THREE.Object3D; lower: THREE.Object3D; foot: THREE.Object3D }];
  root.updateMatrixWorld(true);
  return { root, hips, legs };
}

test("the stepper holds the supporting foot still while the hips move and lands the other on its new spot", () => {
  const { root, hips, legs } = rig();
  const stepper = new StanceStepper(root, legs);
  const from = stepper.stance();
  const to: Stance = { feet: [from.feet[0].clone(), from.feet[1].clone().add(v(0, 0, -0.25))], hips: from.hips.map((h) => h.clone().add(v(0, 0, -0.08))) };
  const planted = from.feet[0].clone();
  let drift = 0;
  for (let i = 0; i <= 60; i++) {
    const u = i / 60;
    // The blended pose under the stepper: legs straight, hips sliding back.
    hips.position.set(0, LEG - 0.02, -0.08 * u);
    for (const l of legs) { l.upper.quaternion.identity(); l.lower.quaternion.identity(); l.foot.quaternion.identity(); }
    root.updateMatrixWorld(true);
    stepper.place("cross", 1 / 60, u, u, from, to);
    const now = stepper.stance();
    drift = Math.max(drift, now.feet[0].distanceTo(planted));
    assert.ok(stepper.lastMiss < 0.005, `miss ${stepper.lastMiss} at ${u}`);
    if (u === 1) assert.ok(now.feet[1].distanceTo(to.feet[1]) < 0.005);
  }
  assert.ok(drift < 0.002, `supporting foot drifted ${drift}`);
});
