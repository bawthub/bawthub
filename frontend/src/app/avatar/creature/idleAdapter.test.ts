import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { adaptIdles, idleRigOf, readIdleAdapter } from "./idleAdapter";
import { decodeIdles, loadPrivateIdles, type IdlePack } from "./privateIdles";

const LEGS = ["leftUpperLeg", "leftLowerLeg", "leftFoot", "rightUpperLeg", "rightLowerLeg", "rightFoot"] as const;

/** A standing body whose legs are `size` times a 0.8 m one; `without` leaves joints out. */
function body(size = 1, without: string[] = []): VRM {
  const nodes = new Map<string, THREE.Object3D>();
  const add = (name: string, parent: string | null, x: number, y: number) => {
    if (without.includes(name)) return;
    const node = new THREE.Object3D();
    node.position.set(x * size, y * size, 0);
    if (parent) nodes.get(parent)!.add(node);
    nodes.set(name, node);
  };
  add("hips", null, 0, 0.9);
  add("spine", "hips", 0, 0.1);
  add("chest", "spine", 0, 0.1);
  add("neck", without.includes("chest") ? "spine" : "chest", 0, 0.2);
  for (const [side, x] of [["left", 0.1], ["right", -0.1]] as const) {
    add(`${side}UpperLeg`, "hips", x, -0.05);
    add(`${side}LowerLeg`, `${side}UpperLeg`, 0, -0.4);
    add(`${side}Foot`, `${side}LowerLeg`, 0, -0.38);
  }
  return { meta: { metaVersion: "1" }, humanoid: { getNormalizedBoneNode: (b: string) => nodes.get(b) ?? null } } as unknown as VRM;
}
const hipsOf = (vrm: VRM) => vrm.humanoid.getNormalizedBoneNode("hips")!.position;

const TURNS: Partial<Record<VRMHumanBoneName, [number, number, number]>> = {
  hips: [0, 0.1, 0.08], spine: [0.1, 0, 0], chest: [0, 0.2, 0], neck: [0, 0, 0.15],
  leftUpperLeg: [-0.3, 0, 0.1], leftLowerLeg: [0.5, 0, 0], leftFoot: [-0.2, 0.1, 0],
  rightUpperLeg: [-0.1, 0, -0.15], rightLowerLeg: [0.25, 0, 0], rightFoot: [-0.1, 0, 0.05],
};
const SHIFT = [0.03, -0.05, 0.01];

function library(vrm: VRM | null) {
  const bones = Object.keys(TURNS) as VRMHumanBoneName[];
  const frame = [...bones.flatMap(b => new THREE.Quaternion().setFromEuler(new THREE.Euler(...TURNS[b]!)).toArray()), ...SHIFT].map(v => Math.round(v * 32767));
  const samples = Buffer.from(new Int16Array([...frame, ...frame, ...frame]).buffer).toString("base64");
  return {
    version: 1, bones, ...(vrm ? { rig: idleRigOf(vrm, hipsOf(vrm)) } : {}),
    clips: ["01", "02"].map(name => ({ name, group: "quiet", duration: 4, samples })),
  };
}

/** Pose the body with a pack's first frame. */
function pose(vrm: VRM, pack: IdlePack) {
  const d = pack.clips[0].data;
  const at = (i: number) => d[i] / 32767;
  pack.bones.forEach((b, i) => vrm.humanoid.getNormalizedBoneNode(b)!.quaternion.set(at(i * 4), at(i * 4 + 1), at(i * 4 + 2), at(i * 4 + 3)).normalize());
  hipsOf(vrm).add(new THREE.Vector3(at(pack.stride - 3), at(pack.stride - 2), at(pack.stride - 1)));
  vrm.humanoid.getNormalizedBoneNode("hips")!.updateMatrixWorld(true);
  const read = (b: VRMHumanBoneName) => {
    const n = vrm.humanoid.getNormalizedBoneNode(b)!;
    return { at: n.getWorldPosition(new THREE.Vector3()), turn: n.getWorldQuaternion(new THREE.Quaternion()) };
  };
  return { read };
}

const adapter = (extra: object = {}) => readIdleAdapter({ adapter: 1, base: "shared", ...extra })!;

test("a body with the library's proportions plays its exact samples and keeps the clip ids", () => {
  const vrm = body(), pack = decodeIdles(library(body()))!;
  const own = adaptIdles(pack, adapter(), vrm, hipsOf(vrm))!;
  assert.deepEqual(own.clips.map(c => c.id), ["pidle-01", "pidle-02"]);
  own.clips.forEach((c, i) => assert.equal(c.data, pack.clips[i].data));
  assert.equal(own.handRoom, 0);
});

for (const size of [0.7, 1.4]) {
  test(`legs ${size} times as long put the feet in the same stance, scaled, with each foot's turn kept`, () => {
    const source = body(), target = body(size), pack = decodeIdles(library(source))!;
    const own = adaptIdles(pack, adapter({ handRoom: 0.2 }), target, hipsOf(target))!;
    assert.equal(own.handRoom, 0.2);
    const restOf = (vrm: VRM) => idleRigOf(vrm, hipsOf(vrm))!;
    const from = { rest: restOf(source), ...pose(source, pack) }, to = { rest: restOf(target), ...pose(target, own) };
    for (const foot of ["leftFoot", "rightFoot"] as const) {
      const a = from.read(foot), b = to.read(foot);
      const moved = a.at.sub(new THREE.Vector3(...from.rest[foot])).multiplyScalar(size);
      assert.ok(b.at.sub(new THREE.Vector3(...to.rest[foot])).distanceTo(moved) < 0.002, `${foot} stands where it should`);
      assert.ok(a.turn.angleTo(b.turn) < 0.005, `${foot} keeps its turn`);
    }
  });
}

test("a joint the rig lacks hands its turn to the one below; a skipped joint is left alone", () => {
  const source = body(), pack = decodeIdles(library(source))!;
  const target = body(1, ["chest"]);
  const own = adaptIdles(pack, adapter(), target, hipsOf(target))!;
  assert.ok(!own.bones.includes("chest"));
  assert.ok(pose(source, pack).read("neck").turn.angleTo(pose(target, own).read("neck").turn) < 0.001);
  const whole = body(), noChest = adaptIdles(pack, adapter({ skipBones: ["chest"] }), whole, hipsOf(whole))!;
  assert.equal(noChest.bones.length, pack.bones.length - 1);
  const i = noChest.bones.indexOf("neck") * 4, j = pack.bones.indexOf("neck") * 4;
  for (let k = 0; k < 4; k++) assert.ok(Math.abs(noChest.clips[0].data[i + k] - pack.clips[0].data[j + k]) <= 2);
});

test("a library without a rig still plays, unfitted", () => {
  const vrm = body(1.4), pack = decodeIdles(library(null))!;
  assert.equal(adaptIdles(pack, adapter(), vrm, hipsOf(vrm))!.clips[0].data, pack.clips[0].data);
});

test("skipped clips are gone; skipping every clip or bad settings leave the ordinary motion", () => {
  const vrm = body(), pack = decodeIdles(library(vrm))!;
  assert.deepEqual(adaptIdles(pack, adapter({ skipClips: ["01"] }), vrm, hipsOf(vrm))!.clips.map(c => c.id), ["pidle-02"]);
  assert.equal(adaptIdles(pack, adapter({ skipClips: ["01", "02"] }), vrm, hipsOf(vrm)), null);
  for (const bad of [null, {}, { version: 1 }, { adapter: 2, base: "a" }, { adapter: 1 }, { adapter: 1, base: "../a" }, { adapter: 1, base: "a", handRoom: 3 },
    { adapter: 1, base: "a", handRoom: "0.1" }, { adapter: 1, base: "a", skipClips: "01" }, { adapter: 1, base: "a", skipBones: ["hips"] }]) assert.equal(readIdleAdapter(bad), null, JSON.stringify(bad));
});

test("a model loads its adapter then the library; a model with its own pack loads only that", async t => {
  const vrm = body(), files: Record<string, unknown> = { Person: { adapter: 1, base: "shared", skipClips: ["02"] }, shared: library(vrm), Critter: library(null) };
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const name = url.split("/").pop()!;
    asked.push(name);
    return files[name] ? Response.json(files[name]) : new Response(null, { status: 404 });
  });
  const load = (name: string) => loadPrivateIdles(`/models/${name}.vrm`, vrm, hipsOf(vrm), new AbortController().signal);
  assert.deepEqual((await load("Person"))!.clips.map(c => c.id), ["pidle-01"]);
  assert.deepEqual((await load("Critter"))!.clips.map(c => c.id), ["pidle-01", "pidle-02"]);
  assert.equal(await load("Nobody"), null);
  assert.deepEqual(asked, ["Person", "shared", "Critter", "Nobody"]);
});

test("the legs a rig needs are all there or it isn't one", () => {
  for (const missing of LEGS) if (missing.endsWith("Foot")) assert.equal(idleRigOf(body(1, [missing]), new THREE.Vector3(0, 0.9, 0)), null);
});
