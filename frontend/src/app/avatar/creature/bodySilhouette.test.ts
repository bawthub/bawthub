import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { BodySilhouette, type SilhouetteFrame } from "./bodySilhouette";

// A tiny skinned avatar: hips (body) and head bones. Slot 0 is the body, slot 1
// a skirt flaring to x=±0.5. Morph 0 ("Hide Dress") pulls the skirt in to the
// legs; morph 1 is a viseme that only moves the head vertex.
function avatar(extraBodyVerts = 0) {
  const hips = new THREE.Bone(), head = new THREE.Bone();
  hips.add(head);
  head.position.y = 1.5;
  const pts: number[] = [], bone: number[] = [];
  const add = (x: number, y: number, b: number) => { pts.push(x, y, 0); bone.push(b); };
  add(0.2, 0.5, 0); add(-0.2, 0.5, 0); // legs (slot 0)
  add(0.5, 0.5, 0); add(-0.5, 0.5, 0); // skirt (slot 1)
  add(0, 1.6, 1); // head
  for (let i = 0; i < extraBodyVerts; i++) add(0.2, 0.5, 0);
  const n = bone.length;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(bone.flatMap((b) => [b, 0, 0, 0]), 4));
  g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(bone.flatMap(() => [1, 0, 0, 0]), 4));
  const idx = [0, 1, 4, 2, 3, 4];
  for (let i = 5; i < n; i++) idx.push(i, i, i);
  g.setIndex(idx);
  g.addGroup(0, 3, 0); g.addGroup(3, 3, 1);
  if (n > 5) g.addGroup(6, idx.length - 6, 0);
  const zero = () => new Float32Array(n * 3);
  const hide = zero(); hide[2 * 3] = -0.3; hide[3 * 3] = 0.3;
  const viseme = zero(); viseme[4 * 3 + 1] = -0.05;
  g.morphAttributes.position = [new THREE.Float32BufferAttribute(hide, 3), new THREE.Float32BufferAttribute(viseme, 3)];
  g.morphTargetsRelative = true;
  const mats = [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()];
  const mesh = new THREE.SkinnedMesh(g, mats);
  mesh.updateMorphTargets();
  mesh.add(hips);
  mesh.bind(new THREE.Skeleton([hips, head]));
  mesh.updateMatrixWorld(true);
  mesh.skeleton.update();
  const body = new Set<THREE.Object3D>([hips]);
  const frame: SilhouetteFrame = { toLocal: new THREE.Matrix4(), lx: 0.1, rx: -0.1, hipWidth: 0.2 };
  return { mesh, mats, body, frame };
}

const settle = (s: BodySilhouette, f: SilhouetteFrame) => { for (let i = 0; i < 1000; i++) s.update(f, 1e9); };
const at = (s: BodySilhouette) => s.at("left", 0.5);

test("a flare behind the palm does not hold it off the thigh", () => {
  const { mesh, body, frame } = avatar();
  mesh.geometry.attributes.position.setZ(2, -0.14);
  const s = new BodySilhouette([mesh], body);
  settle(s, frame);
  const edge = (z: number) => s.at("left", 0.5, 1, 1, z);
  assert.ok(Math.abs(edge(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(edge(-0.14) - 2) < 1e-6);
  assert.equal(edge(0.32), at(s)); // sparse slice: conservative fallback
});

test("the front of the body is its foremost point near a height, whichever way it faces (TASK-4052)", () => {
  const { mesh, body, frame } = avatar();
  mesh.geometry.attributes.position.setZ(0, 0.12);
  mesh.geometry.attributes.position.setZ(1, -0.08);
  const s = new BodySilhouette([mesh], body);
  assert.equal(s.front(0.5, 1, 1, 1), null); // not measured yet
  settle(s, frame);
  const near = (ahead: number, z: number) => { const f = s.front(0.5, 1, 1, ahead)!; assert.ok(f >= z - 1e-6 && f < z + 0.05, `${f} for ${z}`); };
  near(1, 0.12);
  near(-1, 0.08);
  assert.equal(s.front(1.2, 1, 1, 1), null); // nothing at this height
});

test("a moving hand anticipates a wider clothing band without losing clearance", () => {
  const { mesh, body, frame } = avatar();
  const position = mesh.geometry.attributes.position;
  position.setY(0, 0.49);
  position.setY(2, 0.51);
  position.setZ(2, 0.061);
  const s = new BodySilhouette([mesh], body);
  settle(s, frame);
  // The skirt enters the vertical window at .50, and the palm's depth
  // window at .02. Neither crossing should shove the wrist outward.
  const height = (y: number) => s.at("left", y, 1, 0, 0.03);
  const depth = (z: number) => s.at("left", 0.51, 1, 0, z);
  for (const [edge, boundary] of [[height, 0.5], [depth, 0.02]] as const) {
    assert.ok(Math.abs(edge(boundary - 0.000001) - edge(boundary + 0.000001)) < 0.001);
    assert.ok(edge(boundary + 0.001) >= 2 - 1e-6);
  }
});

test("skirt widens the outline; hiding its material narrows it", () => {
  const { mesh, mats, body, frame } = avatar();
  const s = new BodySilhouette([mesh], body);
  settle(s, frame);
  assert.ok(Math.abs(at(s) - 2) < 1e-6, `dress ${at(s)}`); // (0.5 - 0.1) / 0.2
  mats[1].visible = false;
  settle(s, frame);
  assert.ok(Math.abs(at(s) - 0.5) < 1e-6, `legs ${at(s)}`); // (0.2 - 0.1) / 0.2
  mats[1].visible = true;
  settle(s, frame);
  assert.ok(Math.abs(at(s) - 2) < 1e-6);
});

test("a body shape key (Hide Dress) re-measures, both ways", () => {
  const { mesh, body, frame } = avatar();
  const s = new BodySilhouette([mesh], body);
  settle(s, frame);
  mesh.morphTargetInfluences![0] = 1;
  settle(s, frame);
  assert.ok(Math.abs(at(s) - 0.5) < 1e-6, `hidden ${at(s)}`);
  mesh.morphTargetInfluences![0] = 0;
  settle(s, frame);
  assert.ok(Math.abs(at(s) - 2) < 1e-6, `shown ${at(s)}`);
});

test("face shape keys (visemes) never trigger a re-measure", () => {
  const { mesh, body, frame } = avatar();
  const s = new BodySilhouette([mesh], body);
  settle(s, frame);
  const scans = s.scans;
  for (let i = 0; i < 50; i++) { mesh.morphTargetInfluences![1] = (i % 7) / 7; s.update(frame, 1e9); }
  assert.equal(s.scans, scans);
});

test("work is bounded per frame and the last outline stays until the new one is done", () => {
  const { mesh, mats, body, frame } = avatar(20000);
  let clock = 0;
  const s = new BodySilhouette([mesh], body, () => (clock += 0.1)); // each clock read = 0.1 ms
  for (let i = 0; i < 10000 && s.scans === 0; i++) s.update(frame, 1);
  assert.equal(s.scans, 1);
  mats[1].visible = false;
  let frames = 0;
  while (s.scans === 1) {
    s.update(frame, 1);
    frames++;
    if (s.scans === 1) assert.ok(Math.abs(at(s) - 2) < 1e-6, "previous outline kept mid-scan");
    assert.ok(frames < 10000);
  }
  assert.ok(frames > 1, `spread over ${frames} frames`);
  assert.ok(Math.abs(at(s) - 0.5) < 1e-6);
});

test("pending until measured and while a re-measure runs; a newly shown skirt counts as soon as it is reached", () => {
  const { mesh, mats, body, frame } = avatar(20000);
  let clock = 0;
  const s = new BodySilhouette([mesh], body, () => (clock += 0.1));
  assert.equal(s.pending, true);
  assert.equal(s.measured, false);
  assert.equal(at(s), -1);
  mats[1].visible = false; // start fitted
  for (let i = 0; i < 10000 && s.scans === 0; i++) s.update(frame, 1);
  assert.equal(s.pending, false);
  assert.ok(Math.abs(at(s) - 0.5) < 1e-6);
  mats[1].visible = true; // put the skirt on
  s.update(frame, 1);
  assert.equal(s.pending, true);
  assert.equal(s.measured, true, "a re-measure keeps the old outline");
  // The interleaved scan reaches the skirt well before it finishes.
  let frames = 1;
  while (at(s) < 2 && s.scans === 1) { s.update(frame, 1); frames++; }
  assert.equal(s.scans, 1, "skirt counted before the scan finished");
  assert.ok(Math.abs(at(s) - 2) < 1e-6, `partial ${at(s)}`);
  while (s.scans === 1) { s.update(frame, 1); frames++; }
  assert.ok(frames > 2, `scan spread over ${frames} frames`);
  assert.equal(s.pending, false);
  assert.ok(Math.abs(at(s) - 2) < 1e-6);
});

test("a body shape key moved before its keys are classified still re-measures", () => {
  const { mesh, body, frame } = avatar(20000);
  let clock = 0;
  const s = new BodySilhouette([mesh], body, () => (clock += 0.1));
  for (let i = 0; i < 10000 && s.scans === 0; i++) s.update(frame, 1);
  mesh.morphTargetInfluences![0] = 1; // Hide Dress, right after the first outline
  for (let i = 0; i < 10000 && s.scans < 2; i++) s.update(frame, 1);
  assert.equal(s.scans, 2);
  assert.ok(Math.abs(at(s) - 0.5) < 1e-6, `hidden ${at(s)}`);
});

test("the first outline after load lands within a few frames", () => {
  const { mesh, body, frame } = avatar(20000);
  let clock = 0;
  const s = new BodySilhouette([mesh], body, () => (clock += 0.1)); // each clock read = 0.1 ms
  let frames = 0;
  while (s.scans === 0 && frames < 1000) { s.update(frame, 1.5); frames++; }
  assert.ok(frames <= 40, `first outline took ${frames} frames`);
});
