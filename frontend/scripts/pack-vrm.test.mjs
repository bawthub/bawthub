import assert from "node:assert/strict";
import { test } from "node:test";
import { readAccessor } from "./bake-vrm-morphs.mjs";
import { readGlb, writeGlb } from "./compact-vrm.mjs";
import { pack, packGeometry, pictureKinds, unpackGeometry, verifyGeometry } from "./pack-vrm.mjs";
import { sampleModel } from "./pack-vrm.sample.mjs";

const fakeKtx = async (bytes, { linear, fine }) => Buffer.from(`ktx ${linear ? "linear" : "color"} ${fine ? "fine" : "small"} ${bytes.length}`);
const options = { encode: fakeKtx, uastc: /skin/i };
const prim = (glb, name) => glb.json.meshes.find((m) => m.name === name).primitives[0];

test("a packed model is smaller, keeps every name and number, and unpacks to the same shape", async () => {
  const source = await sampleModel();
  const packed = readGlb(writeGlb(await pack(source, options)));
  assert.ok(packed.bin.length < source.bin.length / 2, `${source.bin.length} -> ${packed.bin.length}`);
  assert.deepEqual(packed.json.meshes.map((m) => m.name), ["Body", "Old hair", "Hair"]);
  assert.deepEqual(packed.json.nodes, source.json.nodes);
  assert.deepEqual(packed.json.extras, source.json.extras);
  assert.deepEqual(packed.json.extensions.VRM.humanoid, source.json.extensions.VRM.humanoid);

  const open = await unpackGeometry(packed);
  const was = prim(source, "Body"), is = prim(open, "Body");
  const near = (a, b, by) => {
    const x = readAccessor(source.json, source.bin, a), y = readAccessor(open.json, open.bin, b);
    assert.equal(x.length, y.length);
    x.forEach((v, i) => assert.ok(Math.abs(v - y[i]) <= by, `${v} became ${y[i]}`));
  };
  near(was.attributes.POSITION, is.attributes.POSITION, 1e-4);
  near(was.targets[0].POSITION, is.targets[0].POSITION, 1e-3);
  near(was.attributes.JOINTS_0, is.attributes.JOINTS_0, 0);
});

test("what nothing draws is emptied in place, and still shape-key normals go", async () => {
  const { json } = await pack(await sampleModel(), options);
  const old = json.meshes[1].primitives[0];
  assert.equal(json.accessors[old.attributes.POSITION].count, 3);
  assert.equal(json.materials[1].name, "Old hair");
  assert.equal(json.materials[1].pbrMetallicRoughness, undefined);
  assert.equal(json.meshes[0].primitives[0].targets[0].NORMAL, undefined);
});

test("pictures: normal maps and the named ones get the finer format, the rest the small one", async () => {
  const source = await sampleModel();
  assert.deepEqual([...pictureKinds(source.json).normal], [1]);
  const { json, bin } = await pack(source, options);
  const text = (i) => { const v = json.bufferViews[json.images[i].bufferView]; return bin.toString("latin1", v.byteOffset, v.byteOffset + v.byteLength); };
  assert.match(text(0), /^ktx color fine/);
  assert.match(text(1), /^ktx linear fine/);
  assert.match(text(3), /^ktx color small/);
  assert.deepEqual(json.textures[0], { extensions: { KHR_texture_basisu: { source: 0 } } });
  assert.ok(["KHR_texture_basisu", "EXT_meshopt_compression"].every((e) => json.extensionsRequired.includes(e)));
});

test("decimating thins one mesh, with its shape keys, and leaves the others alone", async () => {
  const source = await sampleModel();
  const packed = await pack(source, { ...options, decimations: [["Hair", 0.3]] });
  const count = (glb, name) => glb.json.accessors[prim(glb, name).indices].count;
  assert.ok(count(packed, "Hair") <= count(source, "Hair") * 0.35);
  assert.equal(count(packed, "Body"), count(source, "Body"));
  const hair = prim(packed, "Hair"), vertices = packed.json.accessors[hair.attributes.POSITION].count;
  for (const a of [...Object.values(hair.attributes), ...Object.values(hair.targets[0])]) assert.equal(packed.json.accessors[a].count, vertices);
  await assert.rejects(pack(source, { ...options, decimations: [["Nope", 0.3]] }), /no mesh named/);
});

test("the check catches changed geometry, and a packed file isn't packed twice", async () => {
  const source = await sampleModel(), packed = await packGeometry(source);
  await verifyGeometry(source, packed);
  const moved = await sampleModel({ lift: 0.01 });
  await assert.rejects(verifyGeometry(moved, packed), /verify/);
  await assert.rejects(pack(packed, options), /already packed/);
});

test("a packed model's bones and shapes can be read without a renderer", async () => {
  globalThis.self ??= globalThis; // GLTFLoader expects a browser
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const { configureModelReader } = await import("../src/app/avatar/loaderSetup.ts");
  const source = await sampleModel();
  delete source.json.extensions; // the sample has too few bones for a real VRM
  const file = new Uint8Array(writeGlb(await pack(source, options))).buffer;
  const loader = new GLTFLoader();
  await assert.rejects(loader.parseAsync(file, ""), "a plain loader can't open it");
  configureModelReader(loader);
  const { scene } = await loader.parseAsync(file, "");
  const body = scene.getObjectByName("Body");
  assert.deepEqual(Object.keys(body.morphTargetDictionary), ["JawOpen"]);
  assert.ok(Math.abs(body.geometry.attributes.position.getX(24) - 1) < 1e-3);
});
