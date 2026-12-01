#!/usr/bin/env node
/**
 * slim-vrm.mjs — VRM0-safe morph-target (blendshape) trimmer.
 *
 * VRChat avatars ship hundreds of facial blendshapes; a web avatar needs ~50
 * (visemes, blink, eye-look, basic emotions). Each dropped morph reclaims its
 * per-vertex delta accessors — the bulk of a VRChat VRM's size.
 *
 * Safety: keeps ALL meshes/nodes/materials/textures at their original indices,
 * so the VRM0 `VRM` extension's mesh/material references stay valid. Its
 * blendShapeMaster binds reference morph targets BY INDEX, so every morph a
 * bind uses is kept automatically and each bind index is remapped to the new
 * target order. Unreferenced accessors/bufferViews are then pruned and
 * re-indexed (the VRM block never references accessors/bufferViews).
 *
 * Usage: node slim-vrm.mjs <in.vrm> <out.vrm> [--keep extra1,extra2]
 */
import { readFileSync, writeFileSync } from "node:fs";

const GLB_MAGIC = 0x46546c67, CHUNK_JSON = 0x4e4f534a, CHUNK_BIN = 0x004e4942;
const align4 = (n) => (n + 3) & ~3;

// ── keep-list: visemes + blink + eye-look + basic emotions ──────────────────
const KEEP = new Set([
  // mouth / visemes (viewer's lip-sync searches JawOpen first, then vrc.v_aa)
  "JawOpen", "MouthClosed",
  "vrc.v_aa", "vrc.v_ch", "vrc.v_dd", "vrc.v_ff", "vrc.v_rr", "vrc.v_ih",
  "vrc.v_e", "vrc.v_ss", "vrc.v_kk", "vrc.v_nn", "vrc.v_oh", "vrc.v_ou",
  "vrc.v_pp", "vrc.v_sil", "vrc.v_th",
  // blink / eyelids
  "vrc.blink", "vrc.blink_left", "vrc.blink_right",
  "vrc.lowerlid_left", "vrc.lowerlid_right",
  "Blink", "Blink L", "Blink R",
  "EyeClosed", "EyeClosedLeft", "EyeClosedRight",
  "EyeWide", "EyeWideLeft", "EyeWideRight",
  "EyeSquint", "EyeSquintLeft", "EyeSquintRight",
  // eye look
  "vrc.looking up", "vrc.looking down",
  "EyeLookUp", "EyeLookUpLeft", "EyeLookUpRight",
  "EyeLookDown", "EyeLookDownLeft", "EyeLookDownRight",
  "EyeLookIn", "EyeLookInLeft", "EyeLookInRight",
  "EyeLookOut", "EyeLookOutLeft", "EyeLookOutRight",
  // basic emotions
  "MouthSmile", "MouthSmileLeft", "MouthSmileRight",
  "MouthFrown", "MouthFrownLeft", "MouthFrownRight",
  "Surprise",
  "BrowInnerUp", "BrowInnerUpLeft", "BrowInnerUpRight",
  "BrowDown", "BrowDownLeft", "BrowDownRight",
  "BrowOuterUp", "BrowOuterUpLeft", "BrowOuterUpRight",
  "Brows Sad", "Brows Angry", "Brows Surprised",
]);

// ── args ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const [input, output] = argv.filter((a) => !a.startsWith("--"));
if (!input || !output) { console.error("usage: node slim-vrm.mjs <in.vrm> <out.vrm> [--keep a,b]"); process.exit(2); }
const ki = argv.indexOf("--keep");
if (ki >= 0 && argv[ki + 1]) argv[ki + 1].split(",").forEach((n) => KEEP.add(n.trim()));

// ── parse GLB ───────────────────────────────────────────────────────────
const buf = readFileSync(input);
if (buf.readUInt32LE(0) !== GLB_MAGIC) throw new Error("not a GLB/VRM");
const total = buf.readUInt32LE(8);
let off = 12, jsonRaw, bin = Buffer.alloc(0);
while (off < total) {
  const len = buf.readUInt32LE(off), type = buf.readUInt32LE(off + 4);
  const data = buf.subarray(off + 8, off + 8 + len);
  if (type === CHUNK_JSON) jsonRaw = data; else if (type === CHUNK_BIN) bin = data;
  off += 8 + len;
}
const g = JSON.parse(jsonRaw.toString("utf8"));

// ── 1. trim morph targets per mesh ──────────────────────────────────────
// VRM0 blendShape binds point at (mesh, morph index); collect them so bound
// morphs (Blink, A, Joy, …) always survive and their indices can be remapped.
const binds = [];
for (const group of g.extensions?.VRM?.blendShapeMaster?.blendShapeGroups || []) {
  for (const b of group.binds || []) if (Number.isInteger(b.mesh) && Number.isInteger(b.index)) binds.push(b);
}
const boundByMesh = new Map();
for (const b of binds) {
  if (!boundByMesh.has(b.mesh)) boundByMesh.set(b.mesh, new Set());
  boundByMesh.get(b.mesh).add(b.index);
}
let droppedMorphs = 0, keptMorphs = 0;
const matched = new Set();
const indexMaps = new Map(); // mesh index -> Map(old morph index -> new)
(g.meshes || []).forEach((mesh, mi) => {
  const names = mesh.extras?.targetNames || mesh.primitives?.[0]?.extras?.targetNames;
  if (!names || !mesh.primitives?.some((p) => p.targets?.length)) return;
  const bound = boundByMesh.get(mi) || new Set();
  const keepIdx = [];
  names.forEach((n, i) => {
    if (KEEP.has(n) || bound.has(i)) { keepIdx.push(i); matched.add(n); }
  });
  indexMaps.set(mi, new Map(keepIdx.map((oldI, newI) => [oldI, newI])));
  droppedMorphs += (names.length - keepIdx.length) * mesh.primitives.length;
  keptMorphs += keepIdx.length * mesh.primitives.length;
  for (const p of mesh.primitives) {
    if (p.targets) p.targets = keepIdx.map((i) => p.targets[i]);
    if (p.extras?.targetNames) p.extras.targetNames = keepIdx.map((i) => p.extras.targetNames[i]);
  }
  const keptNames = keepIdx.map((i) => names[i]);
  if (mesh.extras?.targetNames) mesh.extras.targetNames = keptNames;
  if (mesh.weights) mesh.weights = keepIdx.map((i) => mesh.weights[i]);
});
// Remap bind indices to the trimmed order; drop any bind left pointing at a
// morph that does not exist (out of range in the source file).
let droppedBinds = 0;
for (const group of g.extensions?.VRM?.blendShapeMaster?.blendShapeGroups || []) {
  if (!group.binds) continue;
  group.binds = group.binds.filter((b) => {
    const map = indexMaps.get(b.mesh);
    if (!map) return true; // mesh untouched
    if (!map.has(b.index)) { droppedBinds++; return false; }
    b.index = map.get(b.index);
    return true;
  });
}
if (droppedBinds) console.warn(`slim-vrm: dropped ${droppedBinds} blendShape bind(s) to missing morphs`);
// node-level morph weights follow the mesh's new target order
for (const node of g.nodes || []) {
  if (node.mesh != null && Array.isArray(node.weights)) {
    // best-effort: length now differs; drop stale weights (default 0 is fine)
    const meshTargets = (g.meshes[node.mesh].primitives?.[0]?.targets?.length) || 0;
    if (node.weights.length !== meshTargets) node.weights = new Array(meshTargets).fill(0);
  }
}

// ── 1b. drop morph NORMAL/TANGENT deltas (position-only morphs) ──────────
for (const m of g.meshes || []) for (const p of m.primitives || []) {
  for (const t of p.targets || []) { delete t.NORMAL; delete t.TANGENT; }
}

// ── 1c. sparse-encode morph POSITION deltas (only store moved vertices) ──
// Read each dense morph POSITION accessor from the ORIGINAL bin and rewrite as
// a sparse accessor (base = zeros). Extra index/value buffers are appended to
// the BIN during the rebuild below via the `__extra` marker.
const EPS = 1e-5;
const extras = []; // { bytes: Buffer } appended as new bufferViews
const pushExtra = (bytes) => { extras.push({ bytes }); return extras.length - 1; };
const readF32 = (a) => {
  const bv = g.bufferViews[a.bufferView];
  const stride = bv.byteStride || 12; // VEC3 FLOAT
  const base = (bv.byteOffset || 0) + (a.byteOffset || 0);
  const out = new Float32Array(a.count * 3);
  for (let v = 0; v < a.count; v++) {
    const o = base + v * stride;
    out[v * 3] = bin.readFloatLE(o);
    out[v * 3 + 1] = bin.readFloatLE(o + 4);
    out[v * 3 + 2] = bin.readFloatLE(o + 8);
  }
  return out;
};
let sparsed = 0;
for (const m of g.meshes || []) for (const p of m.primitives || []) {
  for (const t of p.targets || []) {
    const ai = t.POSITION;
    if (ai == null) continue;
    const a = g.accessors[ai];
    if (a.sparse || a.bufferView == null || a.type !== "VEC3" || a.componentType !== 5126) continue;
    const f = readF32(a);
    const idx = [];
    for (let v = 0; v < a.count; v++) {
      if (Math.abs(f[v * 3]) > EPS || Math.abs(f[v * 3 + 1]) > EPS || Math.abs(f[v * 3 + 2]) > EPS) idx.push(v);
    }
    // keep at least one entry (glTF sparse.count must be > 0)
    if (idx.length === 0) idx.push(0);
    if (idx.length >= a.count) continue; // no benefit
    const iBuf = Buffer.alloc(idx.length * 4);
    const vBuf = Buffer.alloc(idx.length * 12);
    idx.forEach((v, k) => {
      iBuf.writeUInt32LE(v, k * 4);
      vBuf.writeFloatLE(f[v * 3], k * 12);
      vBuf.writeFloatLE(f[v * 3 + 1], k * 12 + 4);
      vBuf.writeFloatLE(f[v * 3 + 2], k * 12 + 8);
    });
    a.sparse = {
      count: idx.length,
      indices: { __extra: pushExtra(iBuf), byteOffset: 0, componentType: 5125 },
      values: { __extra: pushExtra(vBuf), byteOffset: 0 },
    };
    delete a.bufferView; delete a.byteOffset; delete a.min; delete a.max;
    sparsed++;
  }
}

// ── 2. mark referenced accessors ────────────────────────────────────────
const accUsed = new Set();
const useAcc = (i) => { if (typeof i === "number") accUsed.add(i); };
for (const m of g.meshes || []) for (const p of m.primitives || []) {
  for (const k in p.attributes || {}) useAcc(p.attributes[k]);
  useAcc(p.indices);
  for (const t of p.targets || []) for (const k in t) useAcc(t[k]);
}
for (const s of g.skins || []) useAcc(s.inverseBindMatrices);
for (const a of g.animations || []) for (const s of a.samplers || []) { useAcc(s.input); useAcc(s.output); }

// ── 3. prune + reindex accessors ────────────────────────────────────────
const accMap = new Map();
const newAccessors = [];
(g.accessors || []).forEach((a, i) => {
  if (accUsed.has(i)) { accMap.set(i, newAccessors.length); newAccessors.push(a); }
});
const remapAcc = (i) => (typeof i === "number" ? accMap.get(i) : i);
for (const m of g.meshes || []) for (const p of m.primitives || []) {
  for (const k in p.attributes || {}) p.attributes[k] = remapAcc(p.attributes[k]);
  if (p.indices != null) p.indices = remapAcc(p.indices);
  for (const t of p.targets || []) for (const k in t) t[k] = remapAcc(t[k]);
}
for (const s of g.skins || []) if (s.inverseBindMatrices != null) s.inverseBindMatrices = remapAcc(s.inverseBindMatrices);
for (const a of g.animations || []) for (const s of a.samplers || []) { s.input = remapAcc(s.input); s.output = remapAcc(s.output); }
g.accessors = newAccessors;

// ── 4. mark referenced bufferViews (from kept accessors + images) ───────
const bvUsed = new Set();
const useBv = (i) => { if (typeof i === "number") bvUsed.add(i); };
for (const a of g.accessors) {
  useBv(a.bufferView);
  if (a.sparse) { useBv(a.sparse.indices?.bufferView); useBv(a.sparse.values?.bufferView); }
}
for (const im of g.images || []) useBv(im.bufferView);

// ── 5. prune + reindex bufferViews, rebuild BIN ─────────────────────────
const bvMap = new Map();
const newBV = [];
const chunks = [];
let cursor = 0;
(g.bufferViews || []).forEach((bv, i) => {
  if (!bvUsed.has(i)) return;
  const s = bv.byteOffset || 0;
  const data = bin.subarray(s, s + bv.byteLength);
  const pad = align4(cursor) - cursor;
  if (pad) { chunks.push(Buffer.alloc(pad, 0)); cursor += pad; }
  const copy = { ...bv, byteOffset: cursor, byteLength: data.length };
  bvMap.set(i, newBV.length);
  newBV.push(copy);
  chunks.push(data);
  cursor += data.length;
});
// append sparse extra buffers as fresh bufferViews
const extraBv = extras.map(({ bytes }) => {
  const pad = align4(cursor) - cursor;
  if (pad) { chunks.push(Buffer.alloc(pad, 0)); cursor += pad; }
  const idx = newBV.length;
  newBV.push({ buffer: 0, byteOffset: cursor, byteLength: bytes.length });
  chunks.push(bytes);
  cursor += bytes.length;
  return idx;
});
const remapBv = (i) => (typeof i === "number" ? bvMap.get(i) : i);
for (const a of g.accessors) {
  if (a.bufferView != null) a.bufferView = remapBv(a.bufferView);
  if (a.sparse) {
    for (const side of [a.sparse.indices, a.sparse.values]) {
      if (side == null) continue;
      if ("__extra" in side) { side.bufferView = extraBv[side.__extra]; delete side.__extra; }
      else if (side.bufferView != null) side.bufferView = remapBv(side.bufferView);
    }
  }
}
for (const im of g.images || []) if (im.bufferView != null) im.bufferView = remapBv(im.bufferView);
g.bufferViews = newBV;
const newBin = Buffer.concat(chunks);
if (g.buffers?.[0]) g.buffers[0].byteLength = newBin.length;

// ── 6. write GLB ────────────────────────────────────────────────────────
let jsonStr = Buffer.from(JSON.stringify(g), "utf8");
const jp = align4(jsonStr.length) - jsonStr.length;
if (jp) jsonStr = Buffer.concat([jsonStr, Buffer.alloc(jp, 0x20)]);
const bp = align4(newBin.length) - newBin.length;
const binPadded = bp ? Buffer.concat([newBin, Buffer.alloc(bp, 0)]) : newBin;
const outTotal = 12 + 8 + jsonStr.length + (binPadded.length ? 8 + binPadded.length : 0);
const head = Buffer.alloc(12);
head.writeUInt32LE(GLB_MAGIC, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(outTotal, 8);
const jh = Buffer.alloc(8); jh.writeUInt32LE(jsonStr.length, 0); jh.writeUInt32LE(CHUNK_JSON, 4);
const parts = [head, jh, jsonStr];
if (binPadded.length) { const bh = Buffer.alloc(8); bh.writeUInt32LE(binPadded.length, 0); bh.writeUInt32LE(CHUNK_BIN, 4); parts.push(bh, binPadded); }
writeFileSync(output, Buffer.concat(parts));

// ── report ──────────────────────────────────────────────────────────────
const requested = [...KEEP];
const notFound = requested.filter((n) => !matched.has(n));
console.log(`[slim-vrm] kept ${matched.size} distinct morphs; dropped ${droppedMorphs} target-slots, kept ${keptMorphs}`);
console.log(`[slim-vrm] matched: ${[...matched].join(", ")}`);
if (notFound.length) console.log(`[slim-vrm] (keep-list names not present, ignored): ${notFound.join(", ")}`);
console.log(`[slim-vrm] morph normals dropped; ${sparsed} POSITION morphs sparse-encoded`);
console.log(`[slim-vrm] accessors ${(g.accessors.length)} kept; bufferViews ${newBV.length} kept`);
console.log(`[slim-vrm] ${(buf.length / 1e6).toFixed(1)}MB -> ${(readFileSync(output).length / 1e6).toFixed(1)}MB  =>  ${output}`);
