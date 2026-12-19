import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { activeMorphLinks, applyShape, createMeshKeyer, discoverModel, MORPH_LINKS, morphBaseName, syncMorphLinks, tileSourceMaterial } from "./utils";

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

/** Body (two numbered primitives), a linked tee (two primitives), an unlinked
 *  skirt with a same-named morph, and a vest linked to a body that isn't there. */
function linkedScene(withBody = true) {
  const root = new THREE.Group();
  const meshes = new Map<string, THREE.Mesh>();
  const add = (parent: THREE.Object3D, name: string, morphs: string[], links?: Record<string, string>) => {
    const mesh = new THREE.Mesh();
    mesh.name = name;
    mesh.morphTargetDictionary = Object.fromEntries(morphs.map((m, i) => [m, i]));
    mesh.morphTargetInfluences = morphs.map(() => 0);
    if (links) mesh.userData[MORPH_LINKS] = links;
    parent.add(mesh);
    meshes.set(name, mesh);
  };
  if (withBody) {
    const body = new THREE.Group();
    body.name = "Bodybaked";
    root.add(body);
    add(body, "Bodybaked_1", ["Chest size"]);
    add(body, "Bodybaked_2", ["Chest size"]);
  }
  const tee = new THREE.Group();
  tee.name = "Tee";
  root.add(tee);
  for (const n of ["Tee_1", "Tee_2"]) add(tee, n, ["Chest size", "Tee fit"], { "Chest size": "Bodybaked::Chest size" });
  add(root, "Skirt", ["Chest size"]);
  add(root, "Vest", ["Bust"], { Bust: "Torso::Bust" });
  const w = (n: string, m = "Chest size") => meshes.get(n)!.morphTargetInfluences![meshes.get(n)!.morphTargetDictionary![m]];
  return { root, meshes, w };
}

test("a linked garment shape follows only its declared source slider", () => {
  const { root, meshes, w } = linkedScene();
  applyShape(meshes, "Bodybaked_1::Chest size", 0.6);
  assert.deepEqual(["Bodybaked_1", "Bodybaked_2", "Tee_1", "Tee_2", "Skirt"].map((n) => w(n)), [0.6, 0.6, 0.6, 0.6, 0]);
  // An unrelated mesh's same-named slider doesn't drive the tee.
  applyShape(meshes, "Skirt::Chest size", 0.9);
  assert.deepEqual([w("Tee_1"), w("Skirt")], [0.6, 0.9]);
  // A stale direct key on the linked shape doesn't fight the body.
  applyShape(meshes, "Tee_1::Chest size", 0.1);
  assert.deepEqual([w("Tee_1"), w("Tee_2")], [0.6, 0.6]);
  // The tee's own fit slider still works.
  applyShape(meshes, "Tee_1::Tee fit", 0.3);
  assert.deepEqual([w("Tee_1", "Tee fit"), w("Tee_2", "Tee fit")], [0.3, 0.3]);
  // Reset returns both to authored weights.
  applyShape(meshes, "Bodybaked_1::Chest size");
  assert.deepEqual(["Bodybaked_1", "Tee_1", "Tee_2"].map((n) => w(n)), [0, 0, 0]);
  // Discovery lists one Chest size per real slider: no tee duplicate.
  const shapes = discoverModel(root, "vrm").morphTargets.map((m) => `${m.meshName}::${m.name}`);
  assert.deepEqual(shapes.filter((k) => k.endsWith("Chest size")), ["Bodybaked_1::Chest size", "Bodybaked_2::Chest size", "Skirt::Chest size"]);
  assert.ok(shapes.includes("Tee_1::Tee fit"));
  // The vest's source isn't in the scene, so its Bust stays its own slider.
  assert.ok(shapes.includes("Vest::Bust"));
  applyShape(meshes, "Vest::Bust", 0.5);
  assert.equal(w("Vest", "Bust"), 0.5);
});

test("without its source a linked shape keeps its own slider", () => {
  const { root, meshes, w } = linkedScene(false);
  assert.deepEqual(activeMorphLinks(meshes).size, 0);
  assert.ok(discoverModel(root, "vrm").morphTargets.some((m) => m.meshName === "Tee_1" && m.name === "Chest size"));
  applyShape(meshes, "Tee_1::Chest size", 0.4);
  assert.deepEqual([w("Tee_1"), w("Tee_2"), w("Skirt")], [0.4, 0.4, 0]);
});

function shapeMesh(parent: THREE.Object3D, meshes: Map<string, THREE.Mesh>, name: string, links?: Record<string, string>) {
  const mesh = new THREE.Mesh();
  mesh.name = name;
  mesh.morphTargetDictionary = { "Chest size": 0 };
  mesh.morphTargetInfluences = [0];
  if (links) mesh.userData[MORPH_LINKS] = links;
  parent.add(mesh);
  meshes.set(name, mesh);
  return mesh;
}

test("a link follows the source its key really selects, not a same-base mesh", () => {
  // Bodybaked_1 and Bodybaked_2 sit in different groups, so neither key
  // selects the other; the tee links to Bodybaked_1 only.
  const root = new THREE.Group();
  const meshes = new Map<string, THREE.Mesh>();
  const [a, b] = [new THREE.Group(), new THREE.Group()];
  root.add(a, b);
  shapeMesh(a, meshes, "Bodybaked_1");
  shapeMesh(b, meshes, "Bodybaked_2");
  shapeMesh(root, meshes, "Tee", { "Chest size": "Bodybaked_1::Chest size" });
  const w = () => ["Bodybaked_1", "Bodybaked_2", "Tee"].map((n) => meshes.get(n)!.morphTargetInfluences![0]);
  applyShape(meshes, "Bodybaked_2::Chest size", 0.8);
  assert.deepEqual(w(), [0, 0.8, 0]);
  applyShape(meshes, "Bodybaked_1::Chest size", 0.5);
  assert.deepEqual(w(), [0.5, 0.8, 0.5]);
  applyShape(meshes, "Bodybaked_2::Chest size");
  assert.deepEqual(w(), [0.5, 0, 0.5]);
  applyShape(meshes, "Bodybaked_1::Chest size");
  assert.deepEqual(w(), [0, 0, 0]);
});

test("an absent numbered source leaves the link off, whatever shares its base name", () => {
  const root = new THREE.Group();
  const meshes = new Map<string, THREE.Mesh>();
  shapeMesh(root, meshes, "Bodybaked_2");
  shapeMesh(root, meshes, "Tee", { "Chest size": "Bodybaked_1::Chest size" });
  const w = () => ["Bodybaked_2", "Tee"].map((n) => meshes.get(n)!.morphTargetInfluences![0]);
  assert.equal(activeMorphLinks(meshes).size, 0);
  assert.ok(discoverModel(root, "vrm").morphTargets.some((m) => m.meshName === "Tee"));
  // A stale preset key for the missing source moves nothing.
  applyShape(meshes, "Bodybaked_1::Chest size", 0.7);
  assert.deepEqual(w(), [0, 0]);
  // The tee keeps its own slider.
  applyShape(meshes, "Tee::Chest size", 0.3);
  assert.deepEqual(w(), [0, 0.3]);
});

test("an unsuffixed source key drives the body's primitives and its linked garment", () => {
  // Crimson's case: the saved key names the first primitive, unsuffixed.
  const root = new THREE.Group();
  const meshes = new Map<string, THREE.Mesh>();
  const body = new THREE.Group();
  body.name = "Body";
  root.add(body);
  for (const n of ["Bodybaked", "Bodybaked_1", "Bodybaked_2"]) shapeMesh(body, meshes, n);
  shapeMesh(root, meshes, "DenimTShirt", { "Chest size": "Bodybaked::Chest size" });
  const w = () => Array.from(meshes.values(), (m) => m.morphTargetInfluences![0]);
  applyShape(meshes, "Bodybaked::Chest size", 0.59);
  assert.deepEqual(w(), [0.59, 0.59, 0.59, 0.59]);
  assert.deepEqual(discoverModel(root, "vrm").morphTargets.map((m) => m.meshName), ["Bodybaked", "Bodybaked_1", "Bodybaked_2"]);
  applyShape(meshes, "Bodybaked::Chest size");
  assert.deepEqual(w(), [0, 0, 0, 0]);
});

test("a link follows only its source morph, under its own destination name", () => {
  // Body primitives carry other shapes too; the tee and overalls link
  // different destination names to the body's Chest size.
  const root = new THREE.Group();
  const meshes = new Map<string, THREE.Mesh>();
  const body = new THREE.Group();
  body.name = "Body";
  root.add(body);
  const add = (parent: THREE.Object3D, name: string, morphs: string[], links?: Record<string, string>) => {
    const mesh = new THREE.Mesh();
    mesh.name = name;
    mesh.morphTargetDictionary = Object.fromEntries(morphs.map((m, i) => [m, i]));
    mesh.morphTargetInfluences = morphs.map(() => 0);
    if (links) mesh.userData[MORPH_LINKS] = links;
    parent.add(mesh);
    meshes.set(name, mesh);
  };
  for (const n of ["Bodybaked", "Bodybaked_1"]) add(body, n, ["Chest size", "MouthSmileRight", "Waist"]);
  add(root, "Tee", ["Chest size", "Waist", "Tee fit"], { "Chest size": "Bodybaked::Chest size", Waist: "Bodybaked::Waist" });
  add(root, "Overalls", ["Bust fit", "Waist"], { "Bust fit": "Bodybaked::Chest size" });
  const w = (n: string, m: string) => meshes.get(n)!.morphTargetInfluences![meshes.get(n)!.morphTargetDictionary![m]];
  const state = () => [w("Bodybaked", "Chest size"), w("Bodybaked_1", "Chest size"), w("Tee", "Chest size"), w("Overalls", "Bust fit"),
    w("Bodybaked", "Waist"), w("Tee", "Waist"), w("Overalls", "Waist"), w("Bodybaked", "MouthSmileRight"), w("Tee", "Tee fit")];
  // Saved Crimson look order: Chest size, then an unrelated smile on the same body mesh.
  applyShape(meshes, "Bodybaked::Chest size", 0.59);
  applyShape(meshes, "Bodybaked::MouthSmileRight", 0.41);
  assert.deepEqual(state(), [0.59, 0.59, 0.59, 0.59, 0, 0, 0, 0.41, 0]);
  // The tee's second link follows the body's waist; the overalls' unlinked Waist doesn't.
  applyShape(meshes, "Bodybaked::Waist", 0.3);
  assert.deepEqual(state(), [0.59, 0.59, 0.59, 0.59, 0.3, 0.3, 0, 0.41, 0]);
  // Resetting the smile and the waist leaves Chest size where it is.
  applyShape(meshes, "Bodybaked::MouthSmileRight");
  applyShape(meshes, "Bodybaked::Waist");
  assert.deepEqual(state(), [0.59, 0.59, 0.59, 0.59, 0, 0, 0, 0, 0]);
  applyShape(meshes, "Bodybaked::Chest size");
  assert.deepEqual(state(), [0, 0, 0, 0, 0, 0, 0, 0, 0]);
  // Discovery hides exactly the linked destinations.
  const shapes = discoverModel(root, "vrm").morphTargets.map((m) => `${m.meshName}::${m.name}`);
  assert.deepEqual(shapes.filter((k) => !k.startsWith("Bodybaked")), ["Tee::Tee fit", "Overalls::Waist"]);
});

test("a follower with its own nonzero file weight resets and loads to its source's weight", () => {
  // Crimson's installed file: body Chest size 0, both garments authored at 0.59.
  const root = new THREE.Group();
  const meshes = new Map<string, THREE.Mesh>();
  const body = new THREE.Group();
  body.name = "Body";
  root.add(body);
  for (const n of ["Bodybaked", "Bodybaked_1"]) shapeMesh(body, meshes, n);
  for (const n of ["DenimTShirt", "DenimOverallShorts"]) {
    shapeMesh(root, meshes, n, { "Chest size": "Bodybaked::Chest size" }).morphTargetInfluences![0] = 0.59;
  }
  const w = () => Array.from(meshes.values(), (m) => m.morphTargetInfluences![0]);
  // Panel discovery: one Chest size per body primitive, none for the garments.
  assert.deepEqual(discoverModel(root, "vrm").morphTargets.map((m) => `${m.meshName}::${m.name}`), ["Bodybaked::Chest size", "Bodybaked_1::Chest size"]);
  // Load with no saved Chest size: garments match the body's 0.
  syncMorphLinks(meshes);
  assert.deepEqual(w(), [0, 0, 0, 0]);
  // Explicit zero, then reset of that override: garments land on the body's default.
  applyShape(meshes, "Bodybaked::Chest size", 0.59);
  assert.deepEqual(w(), [0.59, 0.59, 0.59, 0.59]);
  applyShape(meshes, "Bodybaked::Chest size", 0);
  assert.deepEqual(w(), [0, 0, 0, 0]);
  applyShape(meshes, "Bodybaked::Chest size");
  syncMorphLinks(meshes);
  assert.deepEqual(w(), [0, 0, 0, 0]);
});
