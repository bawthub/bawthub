import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as THREE from "three";
import { findSharedTable } from "./RendererCleanup";

test("finds the page-wide lighting table on any drawn material", () => {
  const table = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const plain = new THREE.MeshBasicMaterial();
  const lit = new THREE.MeshStandardMaterial();
  const undrawn = new THREE.MeshStandardMaterial();
  const drawn = new Map<unknown, unknown>([[plain, { uniforms: {} }], [lit, { uniforms: { dfgLUT: { value: table } } }]]);
  const gl = { properties: { has: (o: unknown) => drawn.has(o), get: (o: unknown) => drawn.get(o) } } as never;
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BufferGeometry(), undrawn));
  assert.equal(findSharedTable(gl, scene), null);
  scene.add(new THREE.Mesh(new THREE.BufferGeometry(), [plain, lit]));
  assert.equal(findSharedTable(gl, scene), table);
});

test("three.js still names the table the way the cleanup looks for it", () => {
  const source = readFileSync(new URL("../../../node_modules/three/src/renderers/WebGLRenderer.js", import.meta.url), "utf8");
  assert.match(source, /m_uniforms\.dfgLUT\.value = getDFGLUT\(\)/);
});

test("every 3D canvas releases its renderer", () => {
  for (const file of ["../AvatarViewer.tsx", "../BoneMappingAdmin.tsx"]) {
    assert.match(readFileSync(new URL(file, import.meta.url), "utf8"), /<RendererCleanup \/>/);
  }
});

test("the viewer's graphics-loss listeners can be taken off", () => {
  // WebKit keeps a canvas for good while it has one of these listeners.
  const source = readFileSync(new URL("../AvatarViewer.tsx", import.meta.url), "utf8");
  const added = source.match(/addEventListener\("webglcontext(lost|restored)"/g) ?? [];
  const removable = source.match(/capture: true, signal: listeners\.signal/g) ?? [];
  assert.equal(added.length, 2);
  assert.equal(removable.length, added.length);
});
