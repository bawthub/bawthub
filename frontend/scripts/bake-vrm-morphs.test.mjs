// The bake reads a source FBX, matches it to a VRM copy, splits UV-tile
// faces into "<material> UV tile r_c" primitives and appends missing shape keys. The fixture is built in
// code: a two-tile strip in an FBX (centimetres, mirrored X) and its VRM
// export (metres) with one shape key left on at export.
import assert from "node:assert/strict";
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readFbxMeshes } from "./fbx-binary.mjs";
import { bake, planFromReport, readAccessor, runBake } from "./bake-vrm-morphs.mjs";
import { readGlb, writeGlb } from "./vrchat-controls.mjs";

// ─── Tiny binary FBX writer (7400 layout) ───────────────────────────────────

function prop(v) {
  if (typeof v === "string") { const s = Buffer.from(v, "latin1"); const h = Buffer.alloc(5); h.write("S", 0, "latin1"); h.writeUInt32LE(s.length, 1); return Buffer.concat([h, s]); }
  if (typeof v === "bigint") { const b = Buffer.alloc(9); b.write("L", 0, "latin1"); b.writeBigInt64LE(v, 1); return b; }
  if (v instanceof Float64Array || v instanceof Int32Array) {
    const t = v instanceof Float64Array ? "d" : "i";
    const data = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    const h = Buffer.alloc(13); h.write(t, 0, "latin1"); h.writeUInt32LE(v.length, 1); h.writeUInt32LE(0, 5); h.writeUInt32LE(data.length, 9);
    return Buffer.concat([h, data]);
  }
  const b = Buffer.alloc(5); b.write("I", 0, "latin1"); b.writeInt32LE(v, 1); return b;
}

function node(name, props = [], children = [], at = 0) {
  const p = Buffer.concat(props.map(prop));
  const head = 13 + name.length;
  let kids = Buffer.alloc(0);
  let off = at + head + p.length;
  for (const c of children) { const b = c(off); kids = Buffer.concat([kids, b]); off += b.length; }
  if (children.length) { kids = Buffer.concat([kids, Buffer.alloc(13)]); off += 13; }
  const h = Buffer.alloc(head);
  h.writeUInt32LE(off, 0); h.writeUInt32LE(props.length, 4); h.writeUInt32LE(p.length, 8); h.writeUInt8(name.length, 12); h.write(name, 13, "latin1");
  return Buffer.concat([h, p, kids]);
}
const n = (name, props, children = []) => (at) => node(name, props, children, at);

// Curved 4x3 grid (x 0..3, y 0..2, metres); tile 0_1 is the quad column
// x 2..3, the rest tile 0_0. FBX stores centimetres.
const CM = 100;
const cps = [];
for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) cps.push([x, y, 0.1 * x * x + 0.05 * y * y]);
const quads = [];
for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) { const a = y * 4 + x; quads.push([a, a + 1, a + 5, a + 4]); }

function fbxBytes() {
  const verts = new Float64Array(cps.flatMap(([x, y, z]) => [x * CM, y * CM, z * CM]));
  const pvi = new Int32Array(quads.flatMap((q) => [q[0], q[1], q[2], ~q[3]]));
  const corners = quads.flat();
  const uv0 = new Float64Array(cps.flatMap(([x, y]) => [x / 4 + 0.05, y / 4 + 0.05]));
  // Whole polygons sit in one tile, as in a real atlas: the x 2..3 column is tile 0_1.
  const uv1 = new Float64Array(quads.flatMap((q) => q.flatMap(() => [cps[q[0]][0] === 2 ? 1.5 : 0.5, 0.5])));
  const layer = (idx, uv, index) => n("LayerElementUV", [idx], [
    n("MappingInformationType", [index ? "ByPolygonVertex" : "ByControlPoint"]),
    n("ReferenceInformationType", [index ? "IndexToDirect" : "Direct"]),
    n("UV", [uv]), ...(index ? [n("UVIndex", [index])] : []),
  ]);
  const objects = n("Objects", [], [
    n("Geometry", [10n, "Strip\u0000\u0001Geometry", "Mesh"], [
      n("Vertices", [verts]), n("PolygonVertexIndex", [pvi]),
      layer(0, uv0, null),
      layer(1, uv1, new Int32Array(corners.map((_, k) => k))),
    ]),
    n("Model", [20n, "Strip\u0000\u0001Model", "Mesh"]),
    n("Geometry", [30n, "Fit\u0000\u0001Geometry", "Shape"], [n("Indexes", [new Int32Array([11])]), n("Vertices", [new Float64Array([0, 0, CM / 10])])]),
    n("Geometry", [31n, "Lift\u0000\u0001Geometry", "Shape"], [n("Indexes", [new Int32Array([0])]), n("Vertices", [new Float64Array([0, CM / 5, 0])])]),
    n("Deformer", [40n, "Fit\u0000\u0001SubDeformer", "BlendShapeChannel"]),
    n("Deformer", [41n, "Lift\u0000\u0001SubDeformer", "BlendShapeChannel"]),
    n("Deformer", [50n, "Strip\u0000\u0001Deformer", "BlendShape"]),
  ]);
  const C = (a, b) => n("C", ["OO", a, b]);
  const conns = n("Connections", [], [C(10n, 20n), C(30n, 40n), C(31n, 41n), C(40n, 50n), C(41n, 50n), C(50n, 10n)]);
  const head = Buffer.alloc(27); head.write("Kaydara FBX Binary  \u0000\u001a\u0000", 0, "latin1"); head.writeUInt32LE(7400, 23);
  let body = Buffer.alloc(0);
  for (const f of [objects, conns]) body = Buffer.concat([body, f(27 + body.length)]);
  return Buffer.concat([head, body, Buffer.alloc(13)]);
}

// VRM: metres, X mirrored, "Lift" (cp 0 up 0.2 m) baked into the export; one
// joint at (0, 0.5, 0); a pre-existing morph "Old".
function vrmBytes() {
  const pos = new Float32Array(cps.flatMap(([x, y, z], i) => [-x, y + (i === 0 ? 0.2 : 0), z]));
  const uv = new Float32Array(cps.flatMap(([x, y]) => [x / 4 + 0.05, 1 - (y / 4 + 0.05)]));
  const joints = new Uint8Array(cps.length * 4);
  const weights = new Float32Array(cps.flatMap(() => [1, 0, 0, 0]));
  const ibm = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -0.5, 0, 1]);
  const old = new Float32Array(cps.length * 3); old[1] = 0.01;
  const tris = new Uint16Array(quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]));
  const parts = [pos, uv, joints, weights, ibm, old, tris];
  const views = []; let off = 0; const bufs = [];
  for (const p of parts) { const b = Buffer.from(p.buffer, p.byteOffset, p.byteLength); views.push({ buffer: 0, byteOffset: off, byteLength: b.length }); bufs.push(b); off += b.length; }
  const bin = Buffer.concat(bufs);
  const json = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: views,
    accessors: [
      { bufferView: 0, componentType: 5126, type: "VEC3", count: 12 },
      { bufferView: 1, componentType: 5126, type: "VEC2", count: 12 },
      { bufferView: 2, componentType: 5121, type: "VEC4", count: 12 },
      { bufferView: 3, componentType: 5126, type: "VEC4", count: 12 },
      { bufferView: 4, componentType: 5126, type: "MAT4", count: 1 },
      { bufferView: 5, componentType: 5126, type: "VEC3", count: 12 },
      { bufferView: 6, componentType: 5123, type: "SCALAR", count: 36 },
    ],
    materials: [{ name: "Mat" }],
    extensions: { VRM: { materialProperties: [{ name: "Mat", shader: "VRM/MToon" }] } },
    nodes: [{ name: "Strip", mesh: 0, skin: 0 }, { name: "Root" }],
    skins: [{ joints: [1], inverseBindMatrices: 4 }],
    meshes: [{ name: "Strip", weights: [0], extras: { targetNames: ["Old"] }, primitives: [
      { attributes: { POSITION: 0, TEXCOORD_0: 1, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 6, material: 0, targets: [{ POSITION: 5 }] },
      { attributes: { POSITION: 0, TEXCOORD_0: 1, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 6, material: 0, targets: [{ POSITION: 5 }] },
    ] }],
  };
  const head = Buffer.alloc(8); head.writeUInt32LE(bin.length, 0); head.writeUInt32LE(0x004e4942, 4);
  return writeGlb(json, Buffer.concat([head, bin]));
}

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-4, `${msg}: ${a} vs ${b}`);

test("FBX reader: control points, per-corner UV sets and blend shapes", () => {
  const m = readFbxMeshes(fbxBytes()).get("Strip");
  assert.equal(m.vertices.length, 36);
  assert.deepEqual(Array.from(m.corners), quads.flat());
  assert.equal(m.uvs[1][2 * 1], 0.5);
  assert.equal(m.uvs[1][2 * 9], 1.5); // corner 9 = quad 2 (x 2..3), tile column 1
  assert.deepEqual([...m.shapes.keys()].sort(), ["Fit", "Lift"]);
});

test("bake splits tile faces into their own material and appends shapes; a shape on at export keeps its look", () => {
  const glb = readGlb(vrmBytes());
  const plan = planFromReport({ controls: [{ reasons: [
    "UV tile 0_1 dissolve on Armature/Strip: no tile mapping declared; shape Fit on Strip: morph not in the VRM; shape Lift on Strip: morph not in the VRM",
    "UV tile 9_9 dissolve on Strip: no tile mapping declared; shape Old on Strip: morph not in the VRM",
  ] }] });
  const { json, rest, summary } = bake({ glb, fbxMeshes: readFbxMeshes(fbxBytes()), plan });
  const bin = rest.subarray(8, 8 + rest.readUInt32LE(0));
  const mesh = json.meshes[0];
  const notes = summary.meshes[0].notes.join("\n");
  assert.deepEqual(mesh.extras.targetNames, ["Old", "Fit", "Lift"]);
  // Lift was on at export: the base loses it and the morph starts at 1.
  assert.deepEqual(mesh.weights, [0, 0, 1]);
  assert.match(notes, /UV tile 9_9: no face/);
  assert.match(notes, /Old already present/);
  // Existing accessors and materials untouched; additions are appended.
  assert.deepEqual(json.accessors.slice(0, 7), glb.json.accessors);
  assert.deepEqual(json.materials.map((m) => m.name), ["Mat", "Mat UV tile 0_1"]);
  assert.deepEqual(json.extensions.VRM.materialProperties.map((m) => m.name), ["Mat", "Mat UV tile 0_1"]);
  assert.equal(mesh.primitives.length, 4);
  for (const p of mesh.primitives) assert.equal(p.targets.length, 3);
  // Tile 0_1 is the x = 3 column: 2 quads = 4 triangles move out.
  const [a, b, c, d] = mesh.primitives;
  assert.equal(c.material, 1); assert.equal(d.material, 1);
  assert.equal(json.accessors[c.indices].count, 12);
  assert.equal(json.accessors[a.indices].count, 24);
  assert.equal(b.indices, a.indices + 2);
  // Tile pieces name their source primitive so a saved hide covers them.
  assert.deepEqual(mesh.primitives.map((p) => p.extras?.bawthubTileOf), [undefined, undefined, 0, 1]);
  assert.equal(c.extras.bawthubPrimCount, 2);
  for (const p of mesh.primitives) assert.ok(json.accessors[p.indices].count > 0, "no empty index accessor");
  const tileVerts = new Set(readAccessor(json, bin, c.indices));
  for (const v of tileVerts) assert.ok([2, 3, 6, 7, 10, 11].includes(v), `vertex ${v} in tile 0_1`);
  const pos = readAccessor(json, bin, a.attributes.POSITION);
  for (const p of mesh.primitives) assert.equal(p.attributes.POSITION, a.attributes.POSITION);
  near(pos[1], 0, "Lift taken out of the base");
  const target = (name) => readAccessor(json, bin, a.targets[mesh.extras.targetNames.indexOf(name)].POSITION);
  near(target("Fit")[11 * 3 + 2], 0.1, "Fit dz (cm to m, VRM axes)");
  near(target("Lift")[1], 0.2, "Lift dy");
});

test("a planned node whose mesh lost its link gets it back and bakes; others stay unlinked", () => {
  const base = readGlb(vrmBytes());
  const orphan = (mutate) => {
    const json = structuredClone(base.json);
    delete json.nodes[0].mesh;
    json.meshes[0].name = "Strip.baked";
    mutate?.(json);
    return { json, rest: base.rest };
  };
  const plan = planFromReport({ controls: [{ reasons: ["UV tile 0_1 dissolve on Strip: no tile mapping declared"] }] });
  const fbxMeshes = readFbxMeshes(fbxBytes());
  const { json, summary } = bake({ glb: orphan(), fbxMeshes, plan });
  assert.deepEqual(summary.reattached, [{ node: "Strip", mesh: "Strip.baked" }]);
  assert.equal(json.nodes[0].mesh, 0);
  assert.deepEqual(json.materials.map((m) => m.name), ["Mat", "Mat UV tile 0_1"]);
  assert.deepEqual(summary.skipped, []);
  // Not in the plan, joints past the skin, or no skin: left alone and reported missing.
  for (const mutate of [
    (j) => { j.nodes[0].name = "Other"; },
    (j) => { j.skins[0].joints = []; },
    (j) => { delete j.nodes[0].skin; },
  ]) {
    const r = bake({ glb: orphan(mutate), fbxMeshes, plan });
    assert.deepEqual(r.summary.reattached, []);
    assert.equal(r.json.nodes[0].mesh, undefined);
  }
});

test("CLI refuses to overwrite an input and needs a plan", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bake-"));
  try {
    const fbx = path.join(dir, "a.fbx"); const vrm = path.join(dir, "a.vrm"); const out = path.join(dir, "b.vrm");
    writeFileSync(fbx, fbxBytes()); writeFileSync(vrm, vrmBytes());
    assert.throws(() => runBake({ fbx, vrm, out: vrm, all: true }), /must not overwrite/);
    assert.throws(() => runBake({ fbx, vrm, out, summary: vrm, all: true }), /must not overwrite/);
    assert.throws(() => runBake({ fbx, vrm, out, summary: out, all: true }), /must not overwrite/);
    const link = path.join(dir, "link.vrm"); linkSync(vrm, link);
    assert.throws(() => runBake({ fbx, vrm, out: link, all: true }), /must not overwrite/);
    assert.deepEqual(readFileSync(vrm), vrmBytes());
    assert.throws(() => runBake({ fbx, vrm, out }), /--report .* or --all/);
    const s = runBake({ fbx, vrm, out, all: true });
    assert.deepEqual(s.meshes[0].morphs.map((m) => m.name), ["UV tile 0_0", "UV tile 0_1", "Fit", "Lift"]);
    assert.ok(readGlb(readFileSync(out)).json.materials.some((m) => m.name === "Mat UV tile 0_0"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
