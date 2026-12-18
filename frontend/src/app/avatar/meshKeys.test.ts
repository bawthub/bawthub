import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { applyShape, createMeshKeyer, discoverModel, morphBaseName, tileSourceMaterial } from "./utils";

test("numbered first primitive drives its siblings and resets to authored weights", () => {
  const group = new THREE.Group();
  const meshes = new Map<string, THREE.Mesh>();
  for (const name of ["Hair_1", "Hair_2", "Hair_3"]) {
    const mesh = new THREE.Mesh();
    mesh.name = name;
    mesh.morphTargetDictionary = { Sweep: 0 };
    mesh.morphTargetInfluences = [1];
    if (name !== "Hair_3") group.add(mesh);
    meshes.set(name, mesh);
  }
  const weights = () => Array.from(meshes.values(), m => m.morphTargetInfluences![0]);
  applyShape(meshes, "Hair_1::Sweep", 0);
  assert.deepEqual(weights(), [0, 0, 1]);
  assert.equal(discoverModel(group, "vrm").morphTargets[0].defaultValue, 1);
  applyShape(meshes, "Hair_1::Sweep", 0.4);
  assert.deepEqual(weights(), [0.4, 0.4, 1]);
  applyShape(meshes, "Hair_1::Sweep");
  assert.deepEqual(weights(), [1, 1, 1]);
});

function scene() {
  const root = new THREE.Group();
  for (const name of ["", "Body", "", "Body"]) {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    mesh.name = name;
    root.add(mesh);
  }
  return root;
}

test("discovery mesh names match mesh-map keys for unnamed and duplicate meshes", () => {
  for (const modelType of ["glb", "vrm", "fbx"]) {
    const root = scene();
    const key = createMeshKeyer(modelType);
    const mapKeys: string[] = [];
    root.traverse((c) => { if ((c as THREE.Mesh).isMesh) mapKeys.push(key(c)); });
    assert.deepEqual(discoverModel(root, modelType).meshes.map((m) => m.name), mapKeys);
  }
  const glb = scene();
  assert.deepEqual(discoverModel(glb, "glb").meshes.map((m) => m.name), ["unnamed_0", "Body", "unnamed_1", "Body__1"]);
});

test("a UV-tile piece takes its source primitive's key", () => {
  const group = new THREE.Group();
  group.name = "Pants";
  const piece = (name: string, ud: Record<string, unknown> = {}) => {
    const m = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    m.name = name; Object.assign(m.geometry.userData, ud); group.add(m);
  };
  piece("Pantsbaked"); piece("Pantsbaked_1");
  piece("Pantsbaked_2", { bawthubTileOf: 1, bawthubPrimCount: 2 });
  const single = new THREE.Group(); single.name = "Body";
  const m = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  m.name = "Body_1"; m.geometry.userData.bawthubTileOf = 0; m.geometry.userData.bawthubPrimCount = 1; single.add(m);
  const key = createMeshKeyer("vrm");
  const keys: string[] = [];
  for (const root of [group, single]) root.traverse((c) => { if ((c as THREE.Mesh).isMesh) keys.push(key(c)); });
  assert.deepEqual(keys, ["Pantsbaked", "Pantsbaked_1", "Pantsbaked_1__1", "Body"]);
});

test("split UV-tile pieces share their source's Meshes row, Shapes and Materials keys", () => {
  const mesh = (name: string, mat: string, ud: Record<string, unknown> = {}, morphs: string[] = []) => {
    const m = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ name: mat }));
    m.name = name; Object.assign(m.geometry.userData, ud);
    if (morphs.length) { m.morphTargetDictionary = Object.fromEntries(morphs.map((n, i) => [n, i])); m.morphTargetInfluences = morphs.map(() => 0); }
    return m;
  };
  const root = new THREE.Group();
  // One-primitive "Pants" split in two: both pieces answer to the node.
  const pants = new THREE.Group(); pants.name = "Pants";
  pants.add(mesh("Pantsbaked", "Denim", { bawthubTileOf: 0, bawthubPrimCount: 1 }, ["Hide Pant Legs"]));
  pants.add(mesh("Pantsbaked_1", "Denim UV tile 0_1", { bawthubTileOf: 0, bawthubPrimCount: 1 }, ["Hide Pant Legs"]));
  // Multi-primitive body: primitive 1's tile piece answers to "Bodybaked_1".
  const body = new THREE.Group(); body.name = "Body";
  body.add(mesh("Bodybaked", "Face", {}, ["Smile"]));
  body.add(mesh("Bodybaked_1", "Skin", {}, ["Smile"]));
  body.add(mesh("Bodybaked_2", "Skin UV tile 1_0", { bawthubTileOf: 1, bawthubPrimCount: 2 }, ["Smile"]));
  root.add(pants, body);
  const d = discoverModel(root, "vrm");
  assert.deepEqual(d.meshes.map((m) => m.name), ["Pants", "Bodybaked", "Bodybaked_1"]);
  assert.deepEqual([...new Set(d.morphTargets.map((m) => `${m.meshName}::${m.name}`))],
    ["Pants::Hide Pant Legs", "Bodybaked::Smile", "Bodybaked_1::Smile"]);
  assert.deepEqual(d.materials.map((m) => `${m.meshName}::${m.materialName}`), ["Pants::Denim", "Bodybaked::Face", "Bodybaked_1::Skin"]);
  // The viewer applies settings by mesh-map key; every piece lands on the
  // same names discovery offered.
  const key = createMeshKeyer("vrm");
  const keys: string[] = [];
  root.traverse((c) => { if ((c as THREE.Mesh).isMesh) keys.push(key(c)); });
  assert.deepEqual(keys, ["Pants", "Pants__1", "Bodybaked", "Bodybaked_1", "Bodybaked_1__1"]);
  assert.deepEqual(keys.map((k) => k.replace(/__\d+$/, "")), ["Pants", "Pants", "Bodybaked", "Bodybaked_1", "Bodybaked_1"]);
  assert.deepEqual(keys.map(morphBaseName), ["Pants", "Pants", "Bodybaked", "Bodybaked", "Bodybaked"]);
  assert.equal(tileSourceMaterial("Skin UV tile 1_0"), "Skin");
  assert.equal(tileSourceMaterial("Skin"), "Skin");
});
