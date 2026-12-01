import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createMeshKeyer, discoverModel } from "./utils";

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
