import assert from "node:assert/strict";
import { test } from "node:test";
import type { VRM } from "@pixiv/three-vrm";
import * as THREE from "three";
import type { ArmSolver } from "./armSolver";
import { CreatureMotion } from "./CreatureMotion";

// A forward-bowed talk clip and an upright idle. Keep one arm track so
// the speech layer really plays even when its spine tracks are masked.
function rig(retargeted: boolean, arms = false, withHead = false) {
  const scene = new THREE.Group();
  const hips = new THREE.Object3D(), chest = new THREE.Object3D(), leftUpperArm = new THREE.Object3D();
  scene.add(hips);
  hips.add(chest);
  chest.add(leftUpperArm);
  const nodes = new Map(Object.entries({ hips, chest, leftUpperArm }));
  if (arms) {
    for (const side of ["left", "right"]) {
      const upper = side === "left" ? leftUpperArm : new THREE.Object3D();
      const lower = new THREE.Object3D(), hand = new THREE.Object3D();
      chest.add(upper);
      upper.position.set(side === "left" ? 0.18 : -0.18, 1.2, 0);
      upper.add(lower);
      lower.add(hand);
      lower.position.y = hand.position.y = -0.23;
      nodes.set(`${side}UpperArm`, upper);
      nodes.set(`${side}LowerArm`, lower);
      nodes.set(`${side}Hand`, hand);
    }
  }
  if (withHead) {
    const neck = new THREE.Object3D(), head = new THREE.Object3D();
    chest.add(neck);
    neck.add(head);
    nodes.set("neck", neck);
    nodes.set("head", head);
  }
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

test("a clip picked by its listed name plays that clip (TASK-3817)", () => {
  const { motion } = rig(true);
  assert.equal(motion.request("Stand and Chat", "user"), true);
  assert.equal(motion.nowPlaying()?.clipId, "Stand_and_Chat");
  assert.deepEqual(motion.gestureNames(), [], "only clips made as gestures are listed");
  motion.dispose();
});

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
  const { arms } = motion as unknown as { arms: ArmSolver };
  arms.silhouette = { measured: true, at: () => 0.5, update: () => {} } as unknown as NonNullable<ArmSolver["silhouette"]>;
  // The swing settles over several frames and never jumps in one (TASK-4015).
  let last = leftUpperArm.rotation.z;
  const settle = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      motion.update({ camera, delta: 1 / 60, speaking: false, open: 0, energy: 0 });
      const step = Math.abs(leftUpperArm.rotation.z - last);
      assert.ok(step < 0.1, `arm turned ${step} rad in frame ${i}`);
      last = leftUpperArm.rotation.z;
    }
  };
  settle(30);
  assert.ok(finger.getWorldPosition(new THREE.Vector3()).x > 0.2);
  hand.position.y = 0.1;
  // Out of the band it lets go at once: a leftover swing pulls the hand into the belly.
  settle(12);
  assert.ok(Math.abs(leftUpperArm.rotation.z) < 1e-2);
  settle(48);
  assert.ok(Math.abs(leftUpperArm.rotation.z) < 1e-3);
  // A hand lifting quickly has let go by the time it leaves the band.
  hand.position.y = -0.44;
  settle(60);
  assert.ok(Math.abs(leftUpperArm.rotation.z) > 0.1);
  for (let y = -0.44; y < -0.15; y += 1.5 / 60) {
    hand.position.y = y;
    settle(1);
  }
  assert.ok(Math.abs(leftUpperArm.rotation.z) < 0.03);
  motion.dispose();
});

test("a hand coming down across the front is not thrown aside when it reaches the body band (TASK-4363)", () => {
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
  const hand = add(leftUpperArm, "leftHand", -0.1, 0.1);
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 4;
  camera.updateMatrixWorld();
  const { arms } = motion as unknown as { arms: ArmSolver };
  arms.silhouette = { measured: true, at: () => 0.8, front: () => null, update: () => {} } as unknown as NonNullable<ArmSolver["silhouette"]>;
  const { pack } = arms as unknown as { pack: { cross: { left: number } } };
  Object.defineProperty(pack.cross, "left", { get: () => 1, set: () => {} });
  const dt = 1 / 60, pace = 1;
  const at = () => { hips.updateWorldMatrix(true, true); return hand.getWorldPosition(new THREE.Vector3()); };
  const frame = () => motion.update({ camera, delta: dt, speaking: false, open: 0, energy: 0 });
  for (let i = 0; i < 30; i++) frame();
  let was = at(), fastest = 0;
  for (let i = 0; i < 90; i++) {
    hand.position.y = Math.max(-0.44, 0.1 - i * dt * pace);
    frame();
    const now = at();
    fastest = Math.max(fastest, now.distanceTo(was) / dt);
    was = now;
  }
  assert.ok(leftUpperArm.rotation.z > 0.3, `still cleared once it is down: ${leftUpperArm.rotation.z}`);
  assert.ok(fastest < 1.8 * pace, `a hand its clip moves at ${pace} m/s went ${fastest.toFixed(2)} m/s`);
  motion.dispose();
});

test("idle swings reverse, wrists sweep behind separately and release for speech", (t) => {
  t.mock.method(Math, "random", () => 0.6);
  const { motion, nodes } = rig(true, true);
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 4;
  camera.updateMatrixWorld();
  const sample = (frames: number) => {
    for (let i = 0; i < frames; i++) motion.update({ camera, delta: 1 / 60, speaking: false, open: 0, energy: 0 });
    return ["leftHand", "rightHand"].map(k => nodes.get(k)!.getWorldPosition(new THREE.Vector3()));
  };
  const [left, right] = sample(60);
  const [outL, outR] = sample(110);
  const [returnL, returnR] = sample(80);
  assert.ok(outL.z < left.z - 0.04 && outR.z > right.z + 0.03);
  assert.ok(returnL.z > left.z + 0.02 && returnR.z < right.z - 0.02);
  // Fixed random stream: transfers start at 2, 9, and 16 seconds.
  const [backL, backR] = sample(860);
  assert.ok(backL.z < -0.14 && backR.z < -0.14);
  assert.ok(backL.x > 0 && backL.x < left.x && backR.x < 0 && backR.x > right.x);
  motion.setState("listening");
  const [start] = sample(1);
  assert.ok(start.distanceTo(backL) < 0.01);
  const [released] = sample(60);
  assert.ok(released.z > -0.05 && released.x > backL.x);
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

test("previousClip names what showed before the current clip", () => {
  const { motion } = rig(true);
  const camera = new THREE.PerspectiveCamera();
  for (let i = 0; i < 30; i++) motion.update({ camera, delta: 1 / 60, speaking: false, open: 0, energy: 0 });
  assert.equal(motion.review.previousClip(), null);
  const before = motion.nowPlaying()!;
  assert.equal(before.clipId, "Idle_4");
  assert.ok(motion.playGesture("Stand_and_Chat"));
  motion.update({ camera, delta: 1 / 60, speaking: false, open: 0, energy: 0 });
  assert.equal(motion.nowPlaying()!.clipId, "Stand_and_Chat");
  assert.equal(motion.review.previousClip()!.clipId, "Idle_4");
  // Not asked while the gesture shows: once it expires back to the idle, the gesture is the one before.
  for (let i = 0; i < 600 && motion.nowPlaying()!.clipId !== "Idle_4"; i++) motion.update({ camera, delta: 1 / 60, speaking: false, open: 0, energy: 0 });
  assert.equal(motion.nowPlaying()!.clipId, "Idle_4");
  assert.equal(motion.review.previousClip()!.clipId, "Stand_and_Chat");
});

test("an idle pack loading late drops the shared idle history but keeps a hold (TASK-3626, TASK-3642)", () => {
  const { motion } = rig(true);
  const camera = new THREE.PerspectiveCamera();
  for (let i = 0; i < 30; i++) motion.update({ camera, delta: 1 / 60, speaking: false, open: 0, energy: 0 });
  assert.deepEqual(motion.review.idleHistory().map((c) => c.clipId), ["Idle_4"]);
  assert.ok(motion.review.holdIdle("Idle_4"));
  let notified = 0;
  motion.review.onShownChange(() => notified++);
  motion.privateIdles = { playing: undefined, heldId: null, clips: [{ id: "pidle-01", label: "Idle 01" }], update() {} } as never;
  assert.deepEqual(motion.review.idleHistory(), []);
  assert.equal(motion.review.heldId, "Idle_4");
  assert.equal(motion.nowPlaying()?.clipId, "Idle_4");
  assert.deepEqual(motion.review.idleClips(), [{ clipId: "pidle-01", label: "Idle 01" }]);
  assert.equal(notified, 1);
});

test("the shared idle under an idle pack can be held as itself; the pack steps aside (TASK-3642)", () => {
  const { motion } = rig(true);
  const camera = new THREE.PerspectiveCamera();
  const frame = () => motion.update({ camera, delta: 1 / 60, speaking: false, open: 0, energy: 0 });
  let packHeld: string | null = null;
  const active: boolean[] = [];
  motion.privateIdles = {
    playing: undefined, get heldId() { return packHeld; }, clips: [{ id: "pidle-01", label: "Idle 01" }],
    hold(id: string | null) { if (id !== null && id !== "pidle-01") return false; packHeld = id; return true; },
    update(_dt: number, on: boolean) { active.push(on); },
  } as never;
  frame();
  assert.equal(active.at(-1), true);
  assert.ok(motion.review.holdIdle("Idle_4"));
  assert.equal(motion.review.heldId, "Idle_4");
  frame();
  assert.equal(active.at(-1), false); // the pack stays faded out
  assert.equal(motion.nowPlaying()?.clipId, "Idle_4");
  // A pack clip takes over the hold; releasing lets the pack choose again.
  assert.ok(motion.review.holdIdle("pidle-01"));
  assert.equal(motion.review.heldId, "pidle-01");
  frame();
  assert.equal(active.at(-1), true);
  assert.ok(motion.review.holdIdle("Idle_4"));
  assert.equal(packHeld, null);
  assert.ok(motion.review.holdIdle(null));
  assert.equal(motion.review.heldId, null);
  assert.equal(motion.review.holdIdle("nope"), false);
  motion.dispose();
});

test("a private idle that reaches the arms forward still rests the hands beside the thighs", () => {
  const { motion, nodes } = rig(true, true);
  const camera = new THREE.PerspectiveCamera();
  const upper = nodes.get("leftUpperArm")!, lower = nodes.get("leftLowerArm")!;
  const reach = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.5); // elbow forward (+z)
  motion.privateIdles = { playing: undefined, update() { upper.quaternion.copy(reach); } } as never;
  for (let i = 0; i < 180; i++) motion.update({ camera, delta: 1 / 60, speaking: false, open: 0, energy: 0 });
  nodes.get("hips")!.updateWorldMatrix(true, true);
  const arm = lower.getWorldPosition(new THREE.Vector3()).sub(upper.getWorldPosition(new THREE.Vector3()));
  const lean = Math.atan2(arm.z, -arm.y);
  // Swung back enough to clear the torso, not so far the elbow splays behind (TASK-3628 round 2).
  assert.ok(lean < 0.3 && lean > 0.05, `elbow eased back from the 0.5 reach, not overcorrected: ${lean.toFixed(3)}`);
});

test("a head tilt mix-in survives a private idle pack that writes the head at full weight", () => {
  const run = (roll: number) => {
    const { motion, nodes } = rig(true, false, true);
    const neck = nodes.get("neck")!, head = nodes.get("head")!;
    const camera = new THREE.PerspectiveCamera();
    const m = motion as unknown as { mixins: { update: () => unknown } };
    m.mixins.update = () => ({ yaw: 0, pitch: 0, roll, eyeYaw: 0, eyePitch: 0, nod: 0 });
    // A pack that owns head and neck at weight 1, like the installed one.
    motion.privateIdles = { playing: undefined, update() { neck.quaternion.identity(); head.quaternion.identity(); } } as never;
    for (let i = 0; i < 30; i++) motion.update({ camera, delta: 1 / 60, speaking: false, open: 0, energy: 0 });
    return head.quaternion.clone();
  };
  const tilted = run(0.1), level = run(0);
  assert.ok(tilted.angleTo(level) > 0.09, `tilt kept: ${tilted.angleTo(level)}`);
});

test("an edited clip swaps into the gesture playing it and plays as posed, without body corrections (TASK-3662)", () => {
  const { motion, leftUpperArm } = rig(true);
  const camera = new THREE.PerspectiveCamera();
  const frame = () => motion.update({ delta: 1 / 30, camera, speaking: false, open: 0, energy: 0 });
  frame();
  assert.ok(motion.playGesture("Stand_and_Chat"));
  for (let i = 0; i < 10; i++) frame();
  const read = motion.readClip("Stand_and_Chat");
  assert.ok(read);
  const posed: [number, number, number, number] = [0, 0, Math.sin(0.4), Math.cos(0.4)];
  motion.setClipOverride("Stand_and_Chat", { name: "x", duration: read.duration, loop: true, interp: "linear",
    keys: [{ t: 0, bones: { leftUpperArm: posed } }, { t: read.duration, bones: { leftUpperArm: posed } }] });
  assert.equal(motion.nowPlaying()?.clipId, "Stand_and_Chat");
  // The playing gesture keeps going on the edited clip.
  assert.ok((motion as unknown as { gesture: { action: THREE.AnimationAction } | null }).gesture?.action.isRunning());
  // Idle as posed: an edited idle shows its pose with no arm corrections on top.
  motion.setClipOverride("Idle_4", { name: "y", duration: 2, loop: true, interp: "linear",
    keys: [{ t: 0, bones: { leftUpperArm: posed } }, { t: 2, bones: { leftUpperArm: posed } }] });
  for (let i = 0; i < 200; i++) frame();
  assert.equal(motion.nowPlaying()?.clipId, "Idle_4");
  assert.ok(leftUpperArm.quaternion.angleTo(new THREE.Quaternion(...posed)) < 0.02);
});

test("an asked-for gesture isn't repeated by the reply's own words (TASK-4985)", () => {
  const heard = (asked: string | null) => {
    const { motion } = rig(true);
    const inner = motion as unknown as { chooseGesture: (cue: string | null, ...rest: unknown[]) => boolean };
    const cues: (string | null)[] = [];
    inner.chooseGesture = (cue) => { cues.push(cue); return true; };
    if (asked) assert.equal(motion.request(asked, "user"), true);
    cues.length = 0;
    motion.setReply("r1", "Hello there! It is good to see you.", true);
    motion.setState("talking");
    const camera = new THREE.PerspectiveCamera();
    for (let i = 0; i < 120; i++) motion.update({ camera, delta: 1 / 60, speaking: true, open: 1, energy: 1 });
    motion.dispose();
    return cues;
  };
  assert.ok(heard(null).includes("wave"), "the greeting waves by itself");
  assert.ok(heard("Agree").includes("wave"), "another gesture doesn't stop it");
  assert.ok(!heard("Wave").includes("wave"));
});
