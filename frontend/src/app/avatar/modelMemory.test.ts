import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFLoader, type GLTF, type GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { registerVrmPlugin } from "./loaderSetup";
import { compactModelGeometry, disposeObject3D, dropUploadedShapeKeys, freeModel, modelMemoryPlugin, releaseParsedBuffers } from "./modelMemory";

/** Two pieces of one 6-vertex mesh, each drawing half, sharing every attribute. */
function splitMesh() {
  const position = new THREE.Float32BufferAttribute(Array.from({ length: 18 }, (_, i) => i), 3);
  const morph = new THREE.Float32BufferAttribute(Array.from({ length: 18 }, (_, i) => i * 10), 3);
  const root = new THREE.Group();
  for (const index of [[0, 1, 2], [3, 4, 5]]) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", position);
    g.morphAttributes.position = [morph];
    g.setIndex(index);
    root.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial()));
  }
  return root;
}

test("each piece keeps only the vertices it draws, with the same positions and shape keys", () => {
  const root = splitMesh();
  compactModelGeometry(root);
  const [, second] = root.children as THREE.Mesh[];
  for (const mesh of root.children as THREE.Mesh[]) {
    assert.equal(mesh.geometry.attributes.position.count, 3);
    assert.equal(mesh.geometry.morphAttributes.position![0].count, 3);
  }
  const g = second.geometry;
  const drawn = Array.from(g.index!.array).map((i) => [g.attributes.position.getX(i), g.morphAttributes.position![0].getX(i)]);
  assert.deepEqual(drawn, [[9, 90], [12, 120], [15, 150]]);
});

test("the VRM plugin is registered once however many models a loader opens", () => {
  const loader = new GLTFLoader();
  const count = () => (loader as unknown as { pluginCallbacks: unknown[] }).pluginCallbacks.length;
  const before = count();
  registerVrmPlugin(loader);
  registerVrmPlugin(loader);
  assert.equal(count(), before + 1);
});

test("parsed buffers are forgotten, textures stay cached", () => {
  const removed: string[] = [];
  const parser = { json: { accessors: [{}], bufferViews: [{}, {}] }, cache: { remove: (k: string) => removed.push(k) }, primitiveCache: { a: 1 } };
  releaseParsedBuffers(parser as unknown as GLTFParser);
  assert.deepEqual(removed, ["accessor:0", "bufferView:0", "bufferView:1"]);
  assert.deepEqual(parser.primitiveCache, {});
});

test("disposing a model frees shader textures too", () => {
  const texture = new THREE.Texture();
  let freed = 0;
  texture.addEventListener("dispose", () => { freed++; });
  const material = new THREE.ShaderMaterial({ uniforms: { shade: { value: texture }, again: { value: texture } } });
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BufferGeometry(), material));
  disposeObject3D(root);
  assert.equal(freed, 1);
});

const sizes = (root: THREE.Object3D) => (root.children as THREE.Mesh[]).flatMap(({ geometry: g }) => (
  [g.index!, g.attributes.position, g.morphAttributes.position![0]].map((a) => (a as THREE.BufferAttribute).array.byteLength)
));

test("the whole-mesh data the pieces replaced is given back while loading", () => {
  const root = splitMesh();
  const g = (root.children[0] as THREE.Mesh).geometry;
  const whole = [g.attributes.position.array, (g.morphAttributes.position![0] as THREE.BufferAttribute).array];
  const parser = { json: {}, cache: { remove() {} }, options: {} } as unknown as GLTFParser;
  const plugin = modelMemoryPlugin(parser) as { afterRoot: (gltf: GLTF) => null };
  plugin.afterRoot({ scenes: [root], animations: [] } as unknown as GLTF);
  assert.deepEqual(whole.map((a) => a.byteLength), [0, 0]);
  assert.ok(sizes(root).every((n) => n > 0), "the pieces keep theirs");
});

test("a freed model holds no vertex data", () => {
  const root = splitMesh();
  compactModelGeometry(root);
  freeModel(root);
  assert.ok(sizes(root).every((n) => n === 0));
});

test("the packed shape keys are dropped once uploaded, other uploads are left alone", () => {
  const seen: number[] = [];
  const context = {
    TEXTURE_2D_ARRAY: 1, TEXTURE_3D: 2,
    texSubImage3D: (...args: unknown[]) => { seen.push((args[10] as ArrayBufferView).byteLength); },
  };
  dropUploadedShapeKeys({ getContext: () => context } as unknown as THREE.WebGLRenderer);
  const send = (target: number, data: ArrayBufferView) => context.texSubImage3D(target, 0, 0, 0, 0, 1, 1, 1, 0, 0, data);
  const shapeKeys = new Float32Array(8), part = new Float32Array(8).subarray(0, 4), volume = new Float32Array(8);
  send(1, shapeKeys); send(1, part); send(2, volume);
  assert.deepEqual(seen, [32, 16, 32]);
  assert.deepEqual([shapeKeys.length, part.length, volume.length], [0, 4, 8]);
});
