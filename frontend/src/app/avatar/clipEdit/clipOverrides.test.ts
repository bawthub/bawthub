import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { CreatureMotion } from "../creature/CreatureMotion";
import { overrideMixerClip, readMixerClip, READ_FPS, type Rig } from "../creature/clipSource";
import { ClipOverrides, type ClipOverride } from "./clipOverrides";

const anim = (name: string): ClipOverride => ({ name, duration: 1, loop: true, interp: "linear", keys: [{ t: 0, bones: {} }] });

describe("ClipOverrides (TASK-3662)", () => {
  it("hands every edit to the motion and gives a reverted clip back its original", () => {
    const calls: [string, string | null][] = [];
    const motion = { setClipOverride: (id: string, a: ClipOverride | null) => calls.push([id, a?.name ?? null]) } as unknown as CreatureMotion;
    const o = new ClipOverrides(() => motion);
    o.set("Talk_2", anim("edited talk"));
    o.set("Gesture_5", anim("edited gesture"));
    calls.length = 0;
    o.set("Talk_2", null);
    assert.deepEqual(calls, [["Talk_2", null], ["Gesture_5", "edited gesture"]]);
    calls.length = 0;
    o.replaceAll("a.vrm", []);
    assert.deepEqual(calls, [["Gesture_5", null]]);
  });

  it("hands a loaded set over once per clip, and drops it when another model starts loading", () => {
    const calls: [string, string | null][] = [];
    const motion = { setClipOverride: (id: string, a: ClipOverride | null) => calls.push([id, a?.name ?? null]) } as unknown as CreatureMotion;
    const o = new ClipOverrides(() => motion);
    o.startModel("a.vrm");
    o.replaceAll("a.vrm", [{ clipId: "Talk_2", animation: anim("talk") }, { clipId: "Idle_1", animation: anim("idle") }]);
    assert.deepEqual(calls, [["Talk_2", "talk"], ["Idle_1", "idle"]]);
    o.startModel("a.vrm");
    assert.ok(o.get("Talk_2"), "a reload of the same model keeps its edits meanwhile");
    o.startModel("b.vrm");
    assert.equal(o.get("Talk_2"), undefined);
    assert.deepEqual(calls.slice(2), [["Talk_2", null], ["Idle_1", null]]);
  });
});

describe("clipSource", () => {
  const hips = new THREE.Object3D();
  const wrist = new THREE.Object3D();
  const rig: Rig = { boneOf: new Map([[hips.uuid, "hips"], [wrist.uuid, "leftHand"]]), hipsUuid: hips.uuid, bindHips: new THREE.Vector3(0, 1, 0), hipHeight: 1 };
  const turned = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1);
  const clip = new THREE.AnimationClip("Talk_2", 2, [
    new THREE.QuaternionKeyframeTrack(`${wrist.uuid}.quaternion`, [0, 2], [0, 0, 0, 1, ...turned.toArray()]),
    new THREE.VectorKeyframeTrack(`${hips.uuid}.position`, [0, 2], [0, 1, 0, 0, 1.1, 0]),
  ]);

  it("reads a clip's poses at once, hips as travel from bind", () => {
    const read = readMixerClip(clip, 2, rig);
    assert.equal(read.times.length, 2 * READ_FPS + 1);
    const end = read.poses.at(-1)!.leftHand;
    assert.ok(new THREE.Quaternion(...end).angleTo(turned) < 1e-6);
    assert.ok(Math.abs(read.hips!.at(-1)![1] - 0.1) < 1e-6);
  });

  it("reads only the joints the editor poses, not eyes or fingers", () => {
    const eye = new THREE.Object3D();
    const eyeRig: Rig = { ...rig, boneOf: new Map([...rig.boneOf, [eye.uuid, "leftEye"]]) };
    const withEye = new THREE.AnimationClip("Idle_4", 2, [...clip.tracks, new THREE.QuaternionKeyframeTrack(`${eye.uuid}.quaternion`, [0, 2], [0, 0, 0, 1, ...turned.toArray()])]);
    const read = readMixerClip(withEye, 2, eyeRig);
    assert.equal(read.poses[0].leftEye, undefined);
    assert.ok(read.poses[0].leftHand);
  });

  it("rewrites only the tracks the edit holds, at the clip's own frame times", () => {
    const flat: ClipOverride = { name: "x", duration: 2, loop: true, interp: "linear", keys: [{ t: 0, bones: { leftHand: [0, 0, 0, 1] } }, { t: 2, bones: { leftHand: [0, 0, 0, 1] } }] };
    const next = overrideMixerClip(clip, flat, rig);
    assert.ok(Array.from(next.tracks[0].values.slice(4)).every((v, i) => Math.abs(v - [0, 0, 0, 1][i]) < 1e-4));
    assert.equal(next.tracks[1], clip.tracks[1]);
    assert.equal(next.duration, 2);
  });

  it("gives a clip without a hips track one when the edit moves the hips (a masked gesture)", () => {
    const upper = new THREE.AnimationClip("Wave", 2, [clip.tracks[0]]);
    assert.equal(readMixerClip(upper, 2, rig).hips, undefined);
    const still: ClipOverride = { name: "x", duration: 2, loop: true, interp: "linear", keys: [{ t: 0, bones: {}, hips: [0, 0, 0] }] };
    assert.equal(overrideMixerClip(upper, still, rig).tracks.length, 1);
    const moved: ClipOverride = { ...still, keys: [{ t: 0, bones: {}, hips: [0, -0.1, 0] }] };
    const hipsTrack = overrideMixerClip(upper, moved, rig).tracks.find((t) => t.name === `${hips.uuid}.position`);
    assert.ok(hipsTrack);
    assert.ok(Math.abs(hipsTrack.values[1] - 0.9) < 1e-6);
  });

  it("gives a masked gesture a track for a joint the edit bends, not one captured at rest", () => {
    const knee = new THREE.Object3D();
    const legRig: Rig = { ...rig, boneOf: new Map([...rig.boneOf, [knee.uuid, "leftLowerLeg"]]) };
    const upper = new THREE.AnimationClip("Wave", 2, [clip.tracks[0]]);
    const atRest: ClipOverride = { name: "x", duration: 2, loop: true, interp: "linear", keys: [{ t: 0, bones: { leftLowerLeg: [0, 0, 0, 1] } }] };
    assert.equal(overrideMixerClip(upper, atRest, legRig).tracks.length, 1);
    const bent: ClipOverride = { ...atRest, keys: [{ t: 0, bones: { leftLowerLeg: turned.toArray() as [number, number, number, number] } }] };
    const kneeTrack = overrideMixerClip(upper, bent, legRig).tracks.find((t) => t.name === `${knee.uuid}.quaternion`);
    assert.ok(kneeTrack);
    assert.ok(Math.abs(kneeTrack.values[2] - turned.z) < 1e-6);
  });
});
