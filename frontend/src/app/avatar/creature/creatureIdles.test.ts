import assert from "node:assert/strict";
import { test } from "node:test";
import type { VRM } from "@pixiv/three-vrm";
import * as THREE from "three";
import { CreatureMotion, type ConversationState } from "./CreatureMotion";
import { MotionSelector } from "./motionSelector";
import { decodeIdles, PrivateIdles } from "./privateIdles";

const encode = (rows: number[][]) => Buffer.from(Int16Array.from(rows.flat(), x => Math.round(32767 * x)).buffer).toString("base64");
const turn = (x: number, y: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, 0)).toArray();

/** A body whose own idle turns the head; the pack turns hips, chest and (wrongly) the head another way. */
function rig(retargeted: boolean, withPack: boolean) {
  const scene = new THREE.Group();
  const nodes = new Map<string, THREE.Object3D>();
  let parent: THREE.Object3D = scene;
  for (const name of ["hips", "chest", "neck", "head"]) {
    const node = new THREE.Object3D();
    node.position.y = 0.3;
    parent.add(node);
    nodes.set(name, node);
    parent = node;
  }
  const get = (name: string) => nodes.get(name) ?? null;
  const vrm = { scene, meta: { metaVersion: "1" }, humanoid: {
    rawRestPose: {}, normalizedHumanBonesRoot: scene, getRawBoneNode: get, getNormalizedBoneNode: get,
  } } as unknown as VRM;
  const rest = [0, 0, 0, 1];
  const rows = Array.from({ length: 121 }, (_, i) => [...rest, ...rest, ...rest, ...turn(0.05, 0.3 * Math.sin((i / 120) * 2 * Math.PI))]);
  const selector = new MotionSelector({ random: () => 0.4, now: () => 0 });
  const motion = new CreatureMotion(vrm, {
    version: 3, fps: 30, bones: ["hips", "chest", "neck", "head"], bind: [...rest, ...rest, ...rest, ...rest],
    clips: [{ name: "Idle_4", frames: 121, q: encode(rows), hips: Buffer.alloc(121 * 6).toString("base64") }],
  }, { retargeted, selector });
  if (withPack) {
    const pack = decodeIdles({ version: 1, bones: ["hips", "chest", "neck", "head"], clips: [0.5, -0.5].map((a, i) => ({
      name: `0${i}`, group: "quiet", duration: 4,
      samples: encode(Array(3).fill([...turn(0, a / 2), ...turn(0.2, a / 2), ...turn(0, a), ...turn(0, a), 0, 0, 0])),
    })) })!;
    motion.privateIdles = new PrivateIdles(vrm, pack, new MotionSelector({ random: () => 0.4 }));
  }
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 3;
  const world = (name: string) => get(name)!.getWorldQuaternion(new THREE.Quaternion());
  return { motion, world, step: (speaking = false) => motion.update({ camera, delta: 1 / 30, speaking, open: 0, energy: 0 }) };
}

test("a creature's pack idle moves the body and leaves the look away and back as it was (TASK-3930)", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const before = rig(false, false), after = rig(false, true);
  let body = 0;
  const played = new Set<string>();
  // Long enough for fades in, crossfades between clips, and out and in again around speech.
  for (let i = 0; i < 30 * 30; i++) {
    const talking = i > 500 && i < 600;
    for (const r of [before, after]) {
      if (i % 30 === 0) r.motion.setState(talking ? "talking" : "idle");
      r.step(talking);
    }
    body = Math.max(body, before.world("chest").angleTo(after.world("chest")));
    const id = after.motion.privateIdles!.playing?.id;
    if (id) played.add(id);
    const off = before.world("head").angleTo(after.world("head"));
    assert.ok(off < 0.02, `head off by ${off} rad at frame ${i}`);
  }
  assert.ok(body > 0.3, `the pack turned the chest only ${body} rad`);
  assert.equal(played.size, 2);
  before.motion.dispose();
  after.motion.dispose();
});

test("a human avatar's pack still turns the head with the body", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const before = rig(true, false), after = rig(true, true);
  let off = 0;
  for (let i = 0; i < 90; i++) {
    before.step();
    after.step();
    off = Math.max(off, before.world("head").angleTo(after.world("head")));
  }
  assert.ok(off > 0.3, `head moved only ${off} rad`);
  before.motion.dispose();
  after.motion.dispose();
});

/** A creature with arms and legs: its own idle hangs the arms, the pack throws them out and steps one leg to the side. */
function limbRig(retargeted = false, withPack = true, fit?: unknown, ownStance?: unknown) {
  const scene = new THREE.Group();
  if (fit !== undefined) scene.userData.bawthubArmFit = fit;
  if (ownStance !== undefined) scene.userData.bawthubStance = ownStance;
  const nodes = new Map<string, THREE.Object3D>();
  const add = (name: string, parent: string | null, x: number, y: number, z = 0) => {
    const node = new THREE.Object3D();
    node.uuid = name; // a mocked Math.random gives every node the same one, and clips find joints by it
    node.position.set(x, y, z);
    (parent ? nodes.get(parent)! : scene).add(node);
    nodes.set(name, node);
  };
  add("hips", null, 0, 0.8);
  add("chest", "hips", 0, 0.3);
  add("neck", "chest", 0, 0.2);
  add("head", "neck", 0, 0.1);
  for (const [side, x] of [["left", 1], ["right", -1]] as const) {
    add(`${side}Shoulder`, "chest", 0.05 * x, 0.15);
    add(`${side}UpperArm`, `${side}Shoulder`, 0.1 * x, 0);
    add(`${side}LowerArm`, `${side}UpperArm`, 0.2 * x, 0);
    add(`${side}Hand`, `${side}LowerArm`, 0.2 * x, 0);
    add(`${side}IndexProximal`, `${side}Hand`, 0.05 * x, 0);
    add(`${side}UpperLeg`, "hips", 0.1 * x, 0);
    add(`${side}LowerLeg`, `${side}UpperLeg`, 0, -0.35, 0.15); // knees bent, as a creature stands
    add(`${side}Foot`, `${side}LowerLeg`, 0, -0.35, -0.15);
  }
  const bones = [...nodes.keys()];
  const get = (name: string) => nodes.get(name) ?? null;
  const vrm = { scene, meta: { metaVersion: "1" }, humanoid: {
    rawRestPose: {}, normalizedHumanBonesRoot: scene, getRawBoneNode: get, getNormalizedBoneNode: get,
  } } as unknown as VRM;
  const roll = (z: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), z).toArray();
  const pose = (turns: Record<string, number[]>) => bones.flatMap((b) => turns[b] ?? [0, 0, 0, 1]);
  // Always moving a little, as a recorded clip is: the mixer doesn't rewrite a still joint, so the pack's pose would stay on it.
  const own = Array.from({ length: 121 }, (_, i) => {
    const a = (i / 120) * 2 * Math.PI;
    // Rows are world turns, so each joint sways its own amount: an equal turn down a limb would leave the lower joints still.
    const sway = (by: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(by * Math.cos(a), 0, by * Math.sin(a))).toArray();
    return pose({ leftUpperArm: roll(-1.3 - 0.02 * Math.sin(a)), rightUpperArm: roll(1.3 + 0.02 * Math.sin(a)), chest: sway(0.02), ...Object.fromEntries(["left", "right"].flatMap((s) => [[`${s}UpperLeg`, sway(0.02)], [`${s}LowerLeg`, sway(0.03)], [`${s}Foot`, sway(0.01)]])) });
  });
  // The listening and thinking clips each take a stance of their own, and raise an arm.
  const stance = (leg: string, z: number) => own.map((row, i) => {
    const out = [...row];
    out.splice(bones.indexOf(leg) * 4, 4, ...roll(z));
    out.splice(bones.indexOf("rightUpperArm") * 4, 4, ...roll(0.6 + 0.02 * Math.sin((i / 120) * 2 * Math.PI)));
    return out;
  });
  const selector = new MotionSelector({ random: () => 0.4, now: () => 0 });
  // Clips get their ids from Math.random, and the mixer plays clips that share one as the same clip. Both rigs of a test draw the same row.
  const random = Math.random;
  let draw = 0;
  Math.random = () => (draw = (draw + 0.618034) % 1);
  const motion = new CreatureMotion(vrm, {
    version: 3, fps: 30, bones, bind: bones.flatMap(() => [0, 0, 0, 1]),
    clips: Object.entries({ Idle_4: own, Listening_Gesture: stance("leftUpperLeg", 0.5), Short_Breathe_and_Look_Around: stance("rightUpperLeg", -0.5) })
      .map(([name, rows]) => ({ name, frames: 121, q: encode(rows), hips: Buffer.alloc(121 * 6).toString("base64") })),
  } as never, { retargeted, selector });
  Math.random = random;
  const flat = { leftUpperArm: roll(-0.6), rightUpperArm: roll(0.6), leftHand: roll(0.7), rightHand: roll(-0.7), leftIndexProximal: roll(0.4), chest: turn(0, 0.2) };
  const pack = decodeIdles({ version: 1, bones: bones.filter((b) => b !== "neck" && b !== "head"), clips: [
    { ...flat, leftUpperLeg: roll(0.3) }, { ...flat, rightUpperLeg: roll(-0.3) },
  ].map((turns: Record<string, number[]>, i) => {
    const row = bones.filter((b) => b !== "neck" && b !== "head").flatMap((b) => turns[b] ?? [0, 0, 0, 1]);
    return { name: `0${i}`, group: "quiet", duration: 6, samples: encode(Array(3).fill([...row, 0, 0, 0])) };
  }) })!;
  const idles = new PrivateIdles(vrm, pack, new MotionSelector({ random: () => 0.4 }));
  if (withPack) motion.privateIdles = idles;
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 3;
  return {
    motion, idles, get,
    at: (name: string, from = "chest") => { scene.updateMatrixWorld(true); return get(from)!.worldToLocal(get(name)!.getWorldPosition(new THREE.Vector3())); },
    world: (name: string) => { scene.updateMatrixWorld(true); return get(name)!.getWorldPosition(new THREE.Vector3()); },
    step: (speaking = false, state: ConversationState = speaking ? "talking" : "idle") => {
      motion.setState(state);
      motion.update({ camera, delta: 1 / 30, speaking, open: 0, energy: 0 });
    },
  };
}

test("a creature's arms and hands hang as in its own idle through the pack and speech (TASK-3942)", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const r = limbRig(), own = limbRig(false, false);
  const played = new Set<string>();
  for (let i = 0; i < 30 * 40; i++) {
    r.step(i > 500 && i < 700);
    own.step(i > 500 && i < 700);
    if (r.idles.playing) played.add(r.idles.playing.id);
    for (const joint of ["leftUpperArm", "rightUpperArm", "leftLowerArm", "leftHand", "rightHand", "leftIndexProximal"]) {
      const off = r.get(joint)!.quaternion.angleTo(own.get(joint)!.quaternion);
      assert.ok(off < 0.02, `${joint} is ${off} rad off its own pose at frame ${i}`);
    }
    for (const hand of ["leftHand", "rightHand"]) {
      const off = r.at(hand).distanceTo(own.at(hand));
      assert.ok(off < 0.01, `${hand} is ${off} m from where it hangs at frame ${i}`);
    }
  }
  assert.equal(played.size, 2);
  r.motion.dispose();
  own.motion.dispose();
});

test("speech never jerks a creature's leg, and a pause in it doesn't bring the idle back (TASK-3942)", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const r = limbRig();
  let last: THREE.Vector3[] | null = null, fastest = 0, back = 0;
  const run = (seconds: number, speaking: boolean) => {
    for (let i = 0; i < seconds * 30; i++) {
      r.step(speaking);
      const legs = ["leftLowerLeg", "leftFoot", "rightLowerLeg", "rightFoot"].map((n) => r.world(n));
      if (last) legs.forEach((p, k) => { fastest = Math.max(fastest, p.distanceTo(last![k]) * 30); });
      last = legs;
    }
  };
  run(4, false);
  assert.equal(r.idles.blend, 1);
  fastest = 0;
  run(4, true);
  for (let i = 0; i < 4; i++) {
    run(0.8, false);
    back = Math.max(back, r.idles.blend);
    run(2, true);
  }
  run(5, false);
  assert.equal(r.idles.blend, 1);
  // 1.3 for this stick figure's one calm step; the old quick fade reached 4.1.
  assert.ok(fastest < 2, `a leg moved at ${fastest} m/s`);
  assert.equal(back, 0, "a pause brought the idle back");
  r.motion.dispose();
});

test("a creature listens and thinks with its upper body, and its legs stay on the idle (TASK-3942)", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const r = limbRig(false, false), idle = limbRig(false, false);
  // A sent message runs through these before the voice starts.
  const states = ["idle", "listening", "thinking", "listening", "talking", "idle"] as const;
  let arm = 0;
  for (const state of states) {
    // Long enough for the clip playing to end its turn and the state's own to take over.
    for (let i = 0; i < 360; i++) {
      r.step(state === "talking", state);
      idle.step();
      for (const joint of ["hips", "leftUpperLeg", "leftLowerLeg", "leftFoot", "rightUpperLeg", "rightLowerLeg", "rightFoot"]) {
        const off = r.get(joint)!.quaternion.angleTo(idle.get(joint)!.quaternion);
        assert.ok(off < 0.02, `${joint} is ${off} rad off the idle while ${state}`);
      }
      if (state === "thinking") arm = Math.max(arm, r.get("rightUpperArm")!.quaternion.angleTo(idle.get("rightUpperArm")!.quaternion));
    }
    if (state === "listening" || state === "thinking") assert.equal(r.motion.nowPlaying()?.slot, state);
  }
  assert.ok(arm > 0.3, `the thinking clip moved the arm only ${arm} rad`);
  r.motion.dispose();
  idle.motion.dispose();
});

test("after speech a creature starts a new idle from its beginning, not the frame it left (TASK-3942)", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const r = limbRig();
  for (let i = 0; i < 90; i++) r.step();
  const left = r.idles.clock!;
  for (let i = 0; i < 120; i++) r.step(true);
  assert.equal(r.idles.clock, null);
  let frames = 0;
  while (!r.idles.clock && frames++ < 120) r.step();
  assert.ok(r.idles.clock!.t < 0.1, `came back at ${r.idles.clock!.t} s`);
  assert.notEqual(r.idles.clock!.id, left.id);
  r.motion.dispose();
});

test("a human avatar's pack still fades out and back in to the same frame", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const r = limbRig(true);
  for (let i = 0; i < 60; i++) r.step();
  const left = r.idles.clock!;
  for (let i = 0; i < 15; i++) r.step(true);
  assert.equal(r.idles.blend, 0);
  while (!r.idles.clock) r.step();
  assert.equal(r.idles.clock!.id, left.id);
  assert.ok(r.idles.clock!.t > left.t);
  r.motion.dispose();
});

/** The room the resting hands are kept at, and how far apart they settle. */
function armFit(fit: unknown, { retargeted = true, pack = "none" as "none" | "on" | "removed" } = {}) {
  const r = limbRig(retargeted, pack !== "none", fit);
  if (pack === "removed") r.motion.privateIdles = undefined;
  for (let i = 0; i < 90; i++) r.step();
  const out = { room: (r.motion as unknown as { arms: { handRoom: number } }).arms.handRoom, apart: r.at("leftHand").distanceTo(r.at("rightHand")) };
  r.motion.dispose();
  return out;
}

test("a model's own arm fit gives its arms room on the shared clips (TASK-4608)", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const plain = armFit(undefined), fitted = armFit({ handRoom: 0.49, spread: 3 });
  assert.equal(plain.room, 0);
  assert.equal(fitted.room, 0.49);
  assert.ok(fitted.apart > plain.apart + 0.005, `hands ${fitted.apart} m apart, ${plain.apart} m without the fit`);
  // A creature on its own clips doesn't use it.
  assert.deepEqual(armFit({ handRoom: 0.49, spread: 3 }, { retargeted: false }), armFit(undefined, { retargeted: false }));
});

test("a model can ask for its resting elbows to be the widest point (TASK-4608)", () => {
  const past = (fit?: unknown) => {
    const r = limbRig(true, false, fit);
    const arms = (r.motion as unknown as { arms: { silhouette: unknown; pose(f: object): void } }).arms;
    // A body wider at the hips, beside the hands, than at the ribs, beside the elbows.
    arms.silhouette = { measured: true, pending: false, update() {}, at: (_: string, y: number) => (y > 0.95 ? 0.1 : 0.5) };
    for (let i = 0; i < 90; i++) {
      // Upright, with straight arms at the sides, as a clip leaves them each frame.
      for (const n of ["hips", "chest", "leftShoulder", "rightShoulder"]) r.get(n)!.quaternion.identity();
      for (const [s, z] of [["left", -1.45], ["right", 1.45]] as const) {
        r.get(`${s}UpperArm`)!.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), z);
        r.get(`${s}LowerArm`)!.quaternion.identity();
      }
      arms.pose({ now: i / 30, dt: 1 / 30, talkShare: 0, gesturing: false, idle: true, speaking: false, breath: 0, liftL: 0, liftR: 0, armSpace: 0 });
    }
    const out = (["left", "right"] as const).map((s, i) => (i ? -1 : 1) * (r.at(`${s}LowerArm`).x - r.at(`${s}Hand`).x));
    r.motion.dispose();
    return out;
  };
  const plain = past();
  for (const d of plain) assert.ok(d < 0, `by default the elbow hangs ${d} m past the hand`);
  for (const d of past({ elbowOut: 0.1 })) assert.ok(d > 0, `the elbow hangs ${d} m past the hand`);
  for (const bad of [-0.1, 0.51, "0.1", NaN]) assert.deepEqual(past({ elbowOut: bad }), plain, String(bad));
});

test("an arm fit that isn't valid is ignored", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const plain = armFit(undefined);
  for (const bad of [null, "wide", {}, { handRoom: -0.1, spread: -1 }, { handRoom: 0.51, spread: 5.1 }, { handRoom: "0.4", spread: "3" }, { handRoom: NaN, spread: Infinity }])
    assert.deepEqual(armFit(bad), plain, JSON.stringify(bad));
});

test("a model's own stance quiets its sway and leaves out the clips it names (TASK-4608)", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const sway = (stance?: unknown) => {
    const r = limbRig(true, false, undefined, stance);
    const x: number[] = [];
    for (let i = 0; i < 30 * 30; i++) { r.step(); x.push(r.world("chest").x); }
    const names = r.motion.clipNames;
    r.motion.dispose();
    return { width: Math.max(...x) - Math.min(...x), names };
  };
  const full = sway(), calm = sway({ sway: 0.3, skipClips: ["Listening_Gesture"] });
  assert.ok(calm.width < full.width * 0.6, `sways ${calm.width} m against ${full.width} m`);
  assert.ok(full.names.includes("Listening_Gesture"));
  assert.ok(!calm.names.includes("Listening_Gesture"));
  for (const bad of [null, "calm", { sway: 4, skipClips: "Idle_4" }, { sway: "0" }]) assert.deepEqual(sway(bad), full);
});

test("a private pack overrides the model's arm fit until it is removed", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const fit = { handRoom: 0.49, spread: 3 };
  assert.deepEqual(armFit(fit, { pack: "on" }), armFit(undefined, { pack: "on" }));
  const back = armFit(fit, { pack: "removed" });
  assert.equal(back.room, 0.49);
  assert.ok(back.apart > armFit(undefined, { pack: "removed" }).apart + 0.005);
});

test("a hand the clip carries across the body passes in front of it, without a snap (TASK-4052)", () => {
  const r = limbRig();
  const front = 0.12, width = 0.2;
  const m = (r.motion as unknown as { arms: { hipWidth: number; pack: { cross: { left: number; right: number } }; clearRestingHands(sil: unknown, dt: number): void } }).arms;
  m.hipWidth = width;
  // Beside the body there is room; only its front matters here.
  const sil = { at: () => -1, front: () => front };
  const frame = (cross: number) => {
    for (const [s, z] of [["left", -1.5], ["right", 1.5]] as const) r.get(`${s}UpperArm`)!.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), z);
    m.pack.cross.left = cross;
    m.clearRestingHands(sil, 1 / 60);
    return { left: r.world("leftHand").z, right: r.world("rightHand").z };
  };
  const beside = frame(0);
  assert.ok(Math.abs(beside.left) < 1e-6, "a hand beside the body stays there");
  let last = beside.left, fastest = 0;
  for (const cross of [1, 0]) for (let i = 0; i < 60; i++) {
    const now = frame(cross);
    fastest = Math.max(fastest, Math.abs(now.left - last));
    last = now.left;
    assert.ok(Math.abs(now.right) < 1e-6, "the other hand is left alone");
    if (cross && i > 20) assert.ok(now.left > front, `the hand is at ${now.left}, behind the body's front`);
  }
  assert.ok(Math.abs(last) < 0.002, `the hand settled at ${last}`);
  assert.ok(fastest < 0.05, `the hand moved ${fastest} m in one frame`);
  r.motion.dispose();
});
