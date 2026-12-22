import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { bodyAxes, moveChain, solveChain, solveTwoBone, turnToward } from "./poseIk";
import { startMove } from "./poseMove";
import { POSE_BONES, POSE_LINKS, type PoseBone } from "@/lib/avatarPoseAnimation";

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

/** A whole body under a turned, scaled root, knees a little bent so the feet can stay planted. */
function body(lean = 0) {
  const at: Partial<Record<PoseBone, [number, number, number]>> = {
    hips: [0, 0.95, 0], spine: [0, 0.07, -0.01], chest: [0, 0.12, 0], upperChest: [0, 0.12, 0], neck: [0, 0.12, 0], head: [0, 0.09, 0],
  };
  for (const [side, x] of [["left", 1], ["right", -1]] as const) {
    Object.assign(at, {
      [`${side}Shoulder`]: [0.03 * x, 0.09, 0], [`${side}UpperArm`]: [0.1 * x, 0, 0], [`${side}LowerArm`]: [0.25 * x, 0, 0], [`${side}Hand`]: [0.23 * x, 0, 0],
      [`${side}UpperLeg`]: [0.09 * x, -0.04, 0], [`${side}LowerLeg`]: [0, -0.42, 0], [`${side}Foot`]: [0, -0.42, 0], [`${side}Toes`]: [0, -0.06, 0.12],
    });
  }
  const joints = new Map<PoseBone, THREE.Object3D>();
  for (const b of POSE_BONES) {
    const o = new THREE.Object3D();
    o.position.set(...at[b]!);
    joints.set(b, o);
  }
  const root = new THREE.Object3D();
  root.rotation.y = 0.6;
  root.scale.setScalar(1.1);
  root.add(joints.get("hips")!);
  for (const [p, c] of POSE_LINKS) joints.get(p)!.add(joints.get(c)!);
  for (const side of ["left", "right"] as const) {
    joints.get(`${side}UpperLeg`)!.rotation.x = -0.5;
    joints.get(`${side}LowerLeg`)!.rotation.x = 1;
    joints.get(`${side}Foot`)!.rotation.x = -0.5;
  }
  joints.get("spine")!.rotation.x = lean;
  root.updateMatrixWorld(true);
  const driver = {
    joints: () => joints,
    setHipsWorld: (t: THREE.Vector3) => {
      joints.get("hips")!.position.copy(root.worldToLocal(t.clone()));
      root.updateMatrixWorld(true);
    },
  };
  return { driver, get: (b: PoseBone) => joints.get(b)! };
}

const sameAngle = (a: THREE.Quaternion, b: THREE.Quaternion) => Math.abs(a.dot(b)) > 1 - 1e-6;

/** Where `bone` goes when it swings about the hips by `rad` around a world axis. */
function swung(b: ReturnType<typeof body>, bone: PoseBone, axis: THREE.Vector3, rad: number) {
  const pivot = world(b.get("hips"));
  return world(b.get(bone)).sub(pivot).applyAxisAngle(axis, rad).add(pivot);
}

for (const bone of ["spine", "leftUpperLeg", "rightUpperLeg"] as const) {
  test(`moving ${bone} turns the pelvis: joint reaches the spot, hips and feet stay, torso keeps its angle`, () => {
    for (const lean of [0, 0.6]) {
      for (const [axis, rad] of [[[1, 0, 0], 0.35], [[1, 0, 0], -0.35], [[0, 0, 1], 0.3], [[0, 0, 1], -0.3]] as const) {
        const b = body(lean);
        const hips = world(b.get("hips")), torso = worldQ(b.get("spine"));
        const feet = (["leftFoot", "rightFoot"] as const).map((f) => ({ f, at: world(b.get(f)), q: worldQ(b.get(f)) }));
        const target = swung(b, bone, new THREE.Vector3(...axis).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.6), rad);
        startMove(b.driver, bone)(target);
        assert.ok(world(b.get(bone)).distanceTo(target) < 1e-4, `${bone} reaches the spot`);
        assert.ok(world(b.get("hips")).distanceTo(hips) < 1e-6, "hips stay");
        assert.ok(sameAngle(worldQ(b.get("spine")), torso), "torso angle kept");
        for (const { f, at, q } of feet) {
          assert.ok(world(b.get(f)).distanceTo(at) < 1e-3, `${f} stays put`);
          assert.ok(sameAngle(worldQ(b.get(f)), q), `${f} keeps its angle`);
        }
      }
    }
  });
}

test("every joint but the hips moves without moving the hips", () => {
  for (const bone of POSE_BONES) {
    const b = body();
    const hips = world(b.get("hips")), from = world(b.get(bone));
    startMove(b.driver, bone)(from.clone().add(new THREE.Vector3(0.03, 0.02, 0.04)));
    assert.ok(world(b.get(bone)).distanceTo(from) > 0.01, `${bone} moved`);
    if (bone === "hips") assert.ok(world(b.get("hips")).distanceTo(hips) > 0.01);
    else assert.ok(world(b.get("hips")).distanceTo(hips) < 1e-6, `${bone} left the hips alone`);
  }
});

test("a foot pulled off the floor comes back down when the joint moves back, in one move or many", () => {
  for (const [bone, axis] of [["spine", [0, 0, 1]], ["leftUpperLeg", [0, 0, 1]], ["rightUpperLeg", [0, 0, 1]], ["hips", null]] as const) {
    const b = body();
    // Stand her up until her legs are nearly straight.
    startMove(b.driver, "hips")(world(b.get("hips")).add(new THREE.Vector3(0, 0.105, 0)));
    const from = world(b.get(bone));
    const feet = (["leftFoot", "rightFoot"] as const).map((f) => ({ f, at: world(b.get(f)) }));
    const far = axis ? swung(b, bone, new THREE.Vector3(...axis).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.6), 0.9) : from.clone().add(new THREE.Vector3(0, 0.3, 0));
    const lift = () => Math.max(...feet.map(({ f, at }) => world(b.get(f)).distanceTo(at)));
    for (let i = 1; i <= 6; i++) startMove(b.driver, bone)(from.clone().lerp(far, i / 6));
    assert.ok(lift() > 0.02, `${bone} pulled a foot up (${lift()})`);
    for (let i = 5; i >= 0; i--) startMove(b.driver, bone)(from.clone().lerp(far, i / 6));
    assert.ok(lift() < 2e-3, `${bone}: feet are back (${lift()})`);
  }
});

test("a knee swung sideways leaves the foot planted; pushed forward it goes there and the foot slides after it", () => {
  const fwd = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.6);
  for (const [knee, foot, hip] of [["leftLowerLeg", "leftFoot", "leftUpperLeg"], ["rightLowerLeg", "rightFoot", "rightUpperLeg"]] as const) {
    let b = body();
    const at = world(b.get(foot)), angle = worldQ(b.get(foot)), top = world(b.get(hip));
    const sideways = world(b.get(knee)).sub(top).applyAxisAngle(at.clone().sub(top).normalize(), 0.5).add(top);
    startMove(b.driver, knee)(sideways);
    assert.ok(world(b.get(knee)).distanceTo(sideways) < 1e-4);
    assert.ok(world(b.get(foot)).distanceTo(at) < 1e-4);
    b = body();
    const out = world(b.get(knee)).addScaledVector(fwd, 0.1).sub(top).setLength(0.42 * 1.1).add(top);
    startMove(b.driver, knee)(out);
    assert.ok(world(b.get(knee)).distanceTo(out) < 1e-4);
    assert.ok(sameAngle(worldQ(b.get(foot)), angle), "foot keeps its angle");
    assert.ok(world(b.get(foot)).distanceTo(at) < 0.12, "foot stays close");
  }
});

test("turnToward sweeps to a spot behind the pivot in small turns and ignores one on the pivot", () => {
  const pivot = new THREE.Object3D(), joint = new THREE.Object3D();
  joint.position.set(0, 0.1, 0);
  pivot.add(joint);
  pivot.updateMatrixWorld(true);
  turnToward(pivot, joint, new THREE.Vector3(0.001, 0, 0));
  assert.ok(sameAngle(pivot.quaternion, new THREE.Quaternion()));
  const behind = new THREE.Vector3(0.01, -1, 0);
  let last = pivot.quaternion.clone();
  for (let i = 0; i < 10; i++) {
    turnToward(pivot, joint, behind);
    assert.ok(last.angleTo(pivot.quaternion) < 0.41);
    last = pivot.quaternion.clone();
  }
  assert.ok(world(joint).distanceTo(behind.normalize().multiplyScalar(0.1)) < 1e-4);
});
