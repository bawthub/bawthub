#!/usr/bin/env node
// Bake the hide and fit morphs a VRChat wheel needs into a COPY of a VRM,
// from the avatar's source FBX.
//
// VRM export keeps one UV set and only the shape keys it was told to keep, so
// Poiyomi UV-tile dissolves ("hide this ear set") and fit shapes ("Harness" on
// a top) arrive with nothing to drive. This tool reads the FBX, matches each
// VRM vertex to its FBX corner, and appends:
//   - per requested UV tile (row, col) of the FBX's second UV set, a new
//     primitive holding exactly that tile's faces, drawn with a copy of the
//     material named "<material> UV tile <row>_<col>", and
//   - each missing FBX shape key under its own name. A shape that was on at
//     export is taken out of the base and its morph starts at weight 1, so
//     the model looks the same until a control changes it.
// vrchat-controls.mjs binds those tile materials by name, so no per-model
// tile table is needed.
//
//   node scripts/bake-vrm-morphs.mjs --fbx Avatar.fbx --vrm in.vrm --out out.vrm \
//     [--report import-report.json] [--all] [--uv 1] [--summary summary.json]
//
// --report bakes exactly what an importer report says is missing ("no tile
// mapping declared", "morph not in the VRM"); --all bakes every tile of every
// multi-tile mesh and every FBX shape the VRM lacks. Append-only: existing
// meshes, morphs, accessors and indices are untouched.

import { readFileSync, writeFileSync, existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { readFbxMeshes } from "./fbx-binary.mjs";
import { readGlb, writeGlb } from "./vrchat-controls.mjs";

/** Material name a split-out tile renders with. */
export const TILE_MATERIAL = (material, tile) => `${material} UV tile ${tile}`;

// ─── glTF accessor IO ───────────────────────────────────────────────────────

const COMP = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

export function readAccessor(json, bin, i) {
  const a = json.accessors[i];
  const n = WIDTH[a.type];
  const [Ctor, size] = COMP[a.componentType];
  const out = new Float32Array(a.count * n);
  if (a.bufferView !== undefined) {
    const bv = json.bufferViews[a.bufferView];
    const stride = bv.byteStride || n * size;
    const base = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const get = { 5120: "getInt8", 5121: "getUint8", 5122: "getInt16", 5123: "getUint16", 5125: "getUint32", 5126: "getFloat32" }[a.componentType];
    const max = { 5121: 255, 5123: 65535, 5120: 127, 5122: 32767 }[a.componentType];
    for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) {
      let v = dv[get](base + k * stride + c * size, true);
      if (a.normalized && max) v /= max;
      out[k * n + c] = v;
    }
  }
  if (a.sparse) {
    const idx = readRaw(json, bin, a.sparse.indices, a.sparse.count, 1, a.sparse.indices.componentType);
    const val = readRaw(json, bin, a.sparse.values, a.sparse.count, n, a.componentType);
    for (let k = 0; k < a.sparse.count; k++) for (let c = 0; c < n; c++) out[idx[k] * n + c] = val[k * n + c];
  }
  void Ctor;
  return out;
}

function readRaw(json, bin, ref, count, n, componentType) {
  const bv = json.bufferViews[ref.bufferView];
  const [Ctor, size] = COMP[componentType];
  const off = bin.byteOffset + (bv.byteOffset ?? 0) + (ref.byteOffset ?? 0);
  const copy = Buffer.from(bin.buffer.slice(off, off + count * n * size));
  return new Ctor(copy.buffer, copy.byteOffset, count * n);
}

// ─── Matching VRM vertices to FBX corners ───────────────────────────────────

const Q = 4096;

/** Least-squares affine map FBX -> VRM from paired points: returns 3x4 rows. */
export function fitAffine(src, dst) {
  const M = Array.from({ length: 4 }, () => new Float64Array(4));
  const B = Array.from({ length: 3 }, () => new Float64Array(4));
  for (let k = 0; k < src.length / 3; k++) {
    const x = [src[k * 3], src[k * 3 + 1], src[k * 3 + 2], 1];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) M[r][c] += x[r] * x[c];
    for (let d = 0; d < 3; d++) for (let r = 0; r < 4; r++) B[d][r] += dst[k * 3 + d] * x[r];
  }
  return B.map((b) => solve4(M.map((row) => Array.from(row)), Array.from(b)));
}

function solve4(A, b) {
  const n = 4;
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    if (Math.abs(A[i][i]) < 1e-12) throw new Error("vertex match is degenerate (cannot fit FBX to VRM)");
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = A[r][i] / A[i][i];
      for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  return b.map((v, i) => v / A[i][i]);
}

const apply = (T, x, y, z, w = 1) => T.map((r) => r[0] * x + r[1] * y + r[2] * z + r[3] * w);

/**
 * For each VRM vertex find its FBX corner: UV0 narrows the candidates, the
 * fitted position picks between corners that share a UV (seams, mirrors).
 */
export function matchVertices(fbx, pos, uv) {
  const fuv = fbx.uvs[0];
  if (!fuv) throw new Error(`FBX mesh ${fbx.name} has no UV set 0`);
  const grid = new Map();
  const cellOf = (u, v) => `${Math.round(u * Q)},${Math.round(v * Q)}`;
  for (let k = 0; k < fbx.corners.length; k++) {
    const key = cellOf(fuv[k * 2], fuv[k * 2 + 1]);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(k);
  }
  const n = pos.length / 3;
  const cands = new Array(n);
  for (let i = 0; i < n; i++) {
    const u = uv[i * 2]; const v = 1 - uv[i * 2 + 1];
    const cu = Math.round(u * Q); const cv = Math.round(v * Q);
    let best = Infinity; let list = [];
    for (let du = -1; du <= 1; du++) for (let dv = -1; dv <= 1; dv++) {
      for (const k of grid.get(`${cu + du},${cv + dv}`) ?? []) {
        const d = Math.hypot(fuv[k * 2] - u, fuv[k * 2 + 1] - v);
        if (d < best - 1e-7) { best = d; list = [k]; } else if (d <= best + 1e-7) list.push(k);
      }
    }
    cands[i] = list;
  }
  const V = fbx.vertices;
  const src = []; const dst = [];
  for (let i = 0; i < n; i++) {
    const c = cands[i];
    if (!c.length || c.some((k) => fbx.corners[k] !== fbx.corners[c[0]])) continue;
    const p = fbx.corners[c[0]];
    src.push(V[p * 3], V[p * 3 + 1], V[p * 3 + 2]); dst.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  }
  if (src.length < 12) throw new Error(`FBX mesh ${fbx.name}: too few UV matches to align (${src.length / 3})`);
  // The export may carry shape keys that were active at export (fit, heels),
  // so refit on the closest half of the pairs to keep only the axis/unit map.
  let T = fitAffine(src, dst);
  for (let round = 0; round < 2; round++) {
    const res = [];
    for (let k = 0; k < src.length / 3; k++) {
      const q = apply(T, src[k * 3], src[k * 3 + 1], src[k * 3 + 2]);
      res.push([Math.hypot(q[0] - dst[k * 3], q[1] - dst[k * 3 + 1], q[2] - dst[k * 3 + 2]), k]);
    }
    res.sort((a, b) => a[0] - b[0]);
    const keep = res.slice(0, Math.max(4, Math.ceil(res.length / 2))).map(([, k]) => k);
    T = fitAffine(keep.flatMap((k) => [src[k * 3], src[k * 3 + 1], src[k * 3 + 2]]), keep.flatMap((k) => [dst[k * 3], dst[k * 3 + 1], dst[k * 3 + 2]]));
  }
  const corner = new Int32Array(n).fill(-1);
  const viaPosition = new Uint8Array(n);
  const byPosition = [];
  const errs = [];
  for (let i = 0; i < n; i++) {
    let pick = -1; let pd = Infinity;
    for (const k of cands[i]) {
      const p = fbx.corners[k];
      const q = apply(T, V[p * 3], V[p * 3 + 1], V[p * 3 + 2]);
      const d = Math.hypot(q[0] - pos[i * 3], q[1] - pos[i * 3 + 1], q[2] - pos[i * 3 + 2]);
      if (d < pd) { pd = d; pick = k; }
    }
    if (pick < 0) { byPosition.push(i); continue; }
    corner[i] = pick; errs.push(pd);
  }
  // Vertices whose UV0 has no FBX counterpart: nearest control point.
  if (byPosition.length) {
    const cell = 0.01;
    const firstCorner = new Int32Array(V.length / 3).fill(-1);
    for (let k = 0; k < fbx.corners.length; k++) if (firstCorner[fbx.corners[k]] < 0) firstCorner[fbx.corners[k]] = k;
    const pts = new Float64Array(V.length);
    const grid3 = new Map();
    for (let p = 0; p < V.length / 3; p++) {
      if (firstCorner[p] < 0) continue;
      const q = apply(T, V[p * 3], V[p * 3 + 1], V[p * 3 + 2]);
      pts.set(q, p * 3);
      const key = q.map((x) => Math.floor(x / cell)).join(",");
      if (!grid3.has(key)) grid3.set(key, []);
      grid3.get(key).push(p);
    }
    for (const i of byPosition) {
      const c = [0, 1, 2].map((d) => Math.floor(pos[i * 3 + d] / cell));
      let best = -1; let bd = Infinity;
      for (let r = 1; r <= 4 && best < 0; r++) {
        for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
          for (const p of grid3.get(`${c[0] + dx},${c[1] + dy},${c[2] + dz}`) ?? []) {
            const d = Math.hypot(pts[p * 3] - pos[i * 3], pts[p * 3 + 1] - pos[i * 3 + 1], pts[p * 3 + 2] - pos[i * 3 + 2]);
            if (d < bd) { bd = d; best = p; }
          }
        }
      }
      if (best >= 0) { corner[i] = firstCorner[best]; viaPosition[i] = 1; errs.push(bd); }
    }
  }
  errs.sort((a, b) => a - b);
  const missing = corner.reduce((s, c) => s + (c < 0 ? 1 : 0), 0);
  return { corner, viaPosition, T, missing, byPosition: byPosition.length, median: errs[errs.length >> 1] ?? 0, p99: errs[Math.floor(errs.length * 0.99)] ?? 0 };
}

// ─── Morph building ─────────────────────────────────────────────────────────

function invertAffine(m) {
  // glTF column-major 4x4 with last row 0,0,0,1; returns translation of inverse.
  const a = [[m[0], m[4], m[8]], [m[1], m[5], m[9]], [m[2], m[6], m[10]]];
  const t = [m[12], m[13], m[14]];
  const det = a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const inv = [
    [(a[1][1] * a[2][2] - a[1][2] * a[2][1]) / det, (a[0][2] * a[2][1] - a[0][1] * a[2][2]) / det, (a[0][1] * a[1][2] - a[0][2] * a[1][1]) / det],
    [(a[1][2] * a[2][0] - a[1][0] * a[2][2]) / det, (a[0][0] * a[2][2] - a[0][2] * a[2][0]) / det, (a[0][2] * a[1][0] - a[0][0] * a[1][2]) / det],
    [(a[1][0] * a[2][1] - a[1][1] * a[2][0]) / det, (a[0][1] * a[2][0] - a[0][0] * a[2][1]) / det, (a[0][0] * a[1][1] - a[0][1] * a[1][0]) / det],
  ];
  return inv.map((r) => -(r[0] * t[0] + r[1] * t[1] + r[2] * t[2]));
}

/** Bind-pose position of each joint of a skin. */
export function jointPoints(json, bin, skinIndex) {
  const skin = json.skins[skinIndex];
  const ibm = readAccessor(json, bin, skin.inverseBindMatrices);
  const out = [];
  for (let j = 0; j < skin.joints.length; j++) out.push(invertAffine(ibm.subarray(j * 16, j * 16 + 16)));
  return out;
}

class BinWriter {
  constructor(json, bin) { this.json = json; this.parts = [bin]; this.length = bin.length; }
  view(bytes) {
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) { this.parts.push(Buffer.alloc(pad)); this.length += pad; }
    this.json.bufferViews.push({ buffer: 0, byteOffset: this.length, byteLength: bytes.byteLength });
    this.parts.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)); this.length += bytes.byteLength;
    return this.json.bufferViews.length - 1;
  }
  sparseVec3(count, indices, values) {
    let idx = Uint32Array.from(indices); let val = Float32Array.from(values);
    if (!idx.length) { idx = new Uint32Array([0]); val = new Float32Array(3); }
    const min = [0, 0, 0]; const max = [0, 0, 0];
    for (let k = 0; k < val.length; k++) { min[k % 3] = Math.min(min[k % 3], val[k]); max[k % 3] = Math.max(max[k % 3], val[k]); }
    this.json.accessors.push({ componentType: 5126, type: "VEC3", count, min, max,
      sparse: { count: idx.length, indices: { bufferView: this.view(idx), componentType: 5125 }, values: { bufferView: this.view(val) } } });
    return this.json.accessors.length - 1;
  }
  finish() {
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) { this.parts.push(Buffer.alloc(pad)); this.length += pad; }
    this.json.buffers[0].byteLength = this.length;
    return Buffer.concat(this.parts);
  }
}

function targetNames(mesh) {
  return mesh.extras?.targetNames ?? mesh.primitives[0]?.extras?.targetNames ?? [];
}

/** Append one morph to every primitive of a mesh; deltaFor(prim) -> {indices, values}. */
function appendMorph(json, w, mesh, name, deltaFor) {
  const names = [...targetNames(mesh)];
  for (const prim of mesh.primitives) {
    const { indices, values } = deltaFor(prim);
    const count = json.accessors[prim.attributes.POSITION].count;
    (prim.targets ??= []).push({ POSITION: w.sparseVec3(count, indices, values) });
    const pn = (prim.extras ??= {}).targetNames;
    if (Array.isArray(pn)) pn.push(name);
  }
  names.push(name);
  (mesh.extras ??= {}).targetNames = names;
  mesh.weights = [...(mesh.weights ?? new Array(names.length - 1).fill(0)), 0];
  for (const prim of mesh.primitives) {
    if (prim.targets.length !== names.length) throw new Error(`${mesh.name}: primitive morph count ${prim.targets.length} != ${names.length}`);
  }
}

/** Shape deltas in VRM space per matched vertex: [[vertex, [dx,dy,dz]], ...]. */
function shapeDeltas(fbx, shape, m) {
  if (!shape.byCp) { shape.byCp = new Map(); for (let k = 0; k < shape.indexes.length; k++) shape.byCp.set(shape.indexes[k], k); }
  const out = [];
  for (let i = 0; i < m.corner.length; i++) {
    if (m.corner[i] < 0) continue;
    const k = shape.byCp.get(fbx.corners[m.corner[i]]);
    if (k === undefined) continue;
    const d = apply(m.T, shape.deltas[k * 3], shape.deltas[k * 3 + 1], shape.deltas[k * 3 + 2], 0);
    if (Math.hypot(...d) >= 1e-7) out.push([i, d]);
  }
  return out;
}

/** VRM position minus the aligned FBX rest position, per vertex. */
function residual(fbx, m) {
  const V = fbx.vertices; const out = new Float64Array(m.pos.length);
  for (let i = 0; i < m.corner.length; i++) {
    if (m.corner[i] < 0) continue;
    const p = fbx.corners[m.corner[i]];
    const q = apply(m.T, V[p * 3], V[p * 3 + 1], V[p * 3 + 2]);
    for (let c = 0; c < 3; c++) out[i * 3 + c] = m.pos[i * 3 + c] - q[c];
  }
  return out;
}

/**
 * Move each requested tile's faces into their own primitive with a copy of
 * the material named "<material> UV tile r_c", so the viewer can hide the
 * tile exactly (no collapsed geometry to stretch). A face's tile comes from
 * the FBX polygon holding all three of its control points. Append-only: the
 * remaining faces get a new index accessor; old accessors stay.
 */
function splitTiles(json, bin, w, mesh, fbx, matchOf, tileOf, want) {
  const polysOf = new Map();
  for (let k = 0; k < fbx.corners.length; k++) {
    const cp = fbx.corners[k];
    if (!polysOf.has(cp)) polysOf.set(cp, new Map());
    polysOf.get(cp).set(fbx.polygon[k], k);
  }
  const faceTile = (m, a, b, c) => {
    const cps = [a, b, c].map((v) => (m.corner[v] < 0 ? -1 : fbx.corners[m.corner[v]]));
    if (cps.every((cp) => cp >= 0)) {
      const [pa, pb, pc] = cps.map((cp) => polysOf.get(cp));
      for (const [poly, k] of pa) if (pb.has(poly) && pc.has(poly)) return tileOf(k);
    }
    // No common polygon (vertex matched by position): majority of corners.
    const count = new Map();
    for (const v of [a, b, c]) if (m.corner[v] >= 0) { const t = tileOf(m.corner[v]); count.set(t, (count.get(t) ?? 0) + 1); }
    return [...count].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
  };
  const vrmExt = json.extensions?.VRM;
  const faces = new Map();
  const added = [];
  const primCount = mesh.primitives.length;
  for (const [pi, prim] of mesh.primitives.entries()) {
    if (prim.indices === undefined || (prim.mode ?? 4) !== 4) continue;
    const m = matchOf(prim);
    const idx = readAccessor(json, bin, prim.indices);
    const groups = new Map(); const rest = [];
    for (let f = 0; f + 2 < idx.length; f += 3) {
      const t = faceTile(m, idx[f], idx[f + 1], idx[f + 2]);
      if (t !== null && want.has(t)) { if (!groups.has(t)) groups.set(t, []); groups.get(t).push(idx[f], idx[f + 1], idx[f + 2]); }
      else rest.push(idx[f], idx[f + 1], idx[f + 2]);
    }
    if (!groups.size) continue;
    const indexAcc = (list) => {
      json.accessors.push({ bufferView: w.view(Uint32Array.from(list)), componentType: 5125, type: "SCALAR", count: list.length });
      return json.accessors.length - 1;
    };
    const base = json.materials[prim.material];
    // The viewer keys a tile's visibility to its source primitive (or to the
    // node when the mesh had one primitive), so saved hide settings still
    // cover every piece after the split.
    const tileOf = { bawthubTileOf: pi, bawthubPrimCount: primCount };
    let reuse = rest.length === 0; // nothing left: the original slot takes a tile
    for (const [t, list] of [...groups].sort()) {
      const name = TILE_MATERIAL(base?.name ?? `material ${prim.material}`, t);
      let mi = json.materials.findIndex((x) => x.name === name);
      if (mi < 0) {
        json.materials.push({ ...structuredClone(base ?? {}), name });
        mi = json.materials.length - 1;
        const props = vrmExt?.materialProperties;
        if (Array.isArray(props) && props.length === mi && props[prim.material]) props.push({ ...structuredClone(props[prim.material]), name });
      }
      if (reuse) {
        reuse = false;
        prim.indices = indexAcc(list);
        prim.material = mi;
        prim.extras = { ...(prim.extras ?? {}), ...tileOf };
      } else {
        added.push({ ...structuredClone(prim), indices: indexAcc(list), material: mi, extras: { ...(prim.extras ?? {}), ...tileOf } });
      }
      faces.set(t, (faces.get(t) ?? 0) + list.length / 3);
    }
    if (rest.length) {
      prim.indices = indexAcc(rest);
      if (primCount === 1) prim.extras = { ...(prim.extras ?? {}), ...tileOf };
    }
  }
  mesh.primitives.push(...added);
  return { faces };
}

// ─── Plan ───────────────────────────────────────────────────────────────────

const TILE_REASON = /UV tile (\d+_\d+) dissolve on (.+?): no tile mapping declared/;
const SHAPE_REASON = /shape (.+?) on (.+?): morph not in the VRM/;

/** What an importer report says is missing: {node: {tiles:Set, shapes:Set}}. */
export function planFromReport(report) {
  const plan = new Map();
  const get = (where) => {
    const leaf = where.split("/").pop();
    if (!plan.has(leaf)) plan.set(leaf, { tiles: new Set(), shapes: new Set() });
    return plan.get(leaf);
  };
  const all = [...(report.controls ?? []), ...(report.baselineUnsupported ? [{ reasons: report.baselineUnsupported }] : [])];
  for (const c of all) for (const r of c.reasons ?? []) {
    for (const part of String(r).split("; ")) {
      let m = TILE_REASON.exec(part);
      if (m) get(m[2]).tiles.add(m[1]);
      m = SHAPE_REASON.exec(part);
      if (m) get(m[2]).shapes.add(m[1]);
    }
  }
  return plan;
}

// ─── Bake ───────────────────────────────────────────────────────────────────

/**
 * A planned node that lost its mesh link while its mesh stayed in the file
 * (a skinned node with no `mesh`, and exactly one unreferenced mesh named
 * after it, optionally with a ".baked" suffix) gets the link back, so the
 * bake and the viewer can reach it. Its joints must fit the node's skin; the
 * FBX vertex match later confirms it is the same mesh.
 */
export function reattachOrphanMeshes(json, bin, names) {
  const used = new Set(json.nodes.map((n) => n.mesh).filter((m) => m !== undefined));
  const out = [];
  for (const name of names) {
    const nodes = json.nodes.filter((n) => n.name === name);
    if (nodes.length !== 1 || nodes[0].mesh !== undefined || nodes[0].skin === undefined) continue;
    const node = nodes[0];
    const cands = json.meshes.map((m, i) => i).filter((i) => !used.has(i) && (json.meshes[i].name === name || json.meshes[i].name === `${name}.baked`));
    if (cands.length !== 1) continue;
    const joints = json.skins[node.skin].joints.length;
    const fits = json.meshes[cands[0]].primitives.every((p) => {
      if (p.attributes.JOINTS_0 === undefined) return false;
      return readAccessor(json, bin, p.attributes.JOINTS_0).every((j) => j < joints);
    });
    if (!fits) continue;
    node.mesh = cands[0];
    used.add(cands[0]);
    out.push({ node: name, mesh: json.meshes[cands[0]].name });
  }
  return out;
}

/**
 * Bake into a parsed GLB. Returns {json, rest, summary}. `plan` maps VRM node
 * names to {tiles, shapes}; with `all` every multi-tile mesh and missing
 * shape is baked.
 */
export function bake({ glb, fbxMeshes, plan = new Map(), all = false, uvSet = 1 }) {
  const json = structuredClone(glb.json);
  const len = glb.rest.readUInt32LE(0);
  const bin = glb.rest.subarray(8, 8 + len);
  const tail = glb.rest.subarray(8 + len);
  const w = new BinWriter(json, bin);
  const summary = { meshes: [], skipped: [], reattached: [] };
  const wanted = [...plan].filter(([, w]) => w.tiles.size || w.shapes.size).map(([name]) => name);
  summary.reattached = reattachOrphanMeshes(json, bin, wanted);
  const done = new Set();
  json.nodes.forEach((node) => {
    if (node.mesh === undefined || done.has(node.mesh)) return;
    const want = plan.get(node.name) ?? { tiles: new Set(), shapes: new Set() };
    const fbx = fbxMeshes.get(node.name);
    if (!all && !want.tiles.size && !want.shapes.size) return;
    if (!fbx) { if (want.tiles.size || want.shapes.size) summary.skipped.push({ node: node.name, reason: "no FBX mesh of that name" }); return; }
    done.add(node.mesh);
    const mesh = json.meshes[node.mesh];
    const have = new Set(targetNames(mesh));
    const uv1 = fbx.uvs[uvSet];
    let shapes = [...want.shapes];
    if (all) shapes = [...new Set([...shapes, ...fbx.shapes.keys()])].filter((s) => !s.startsWith("--"));
    // Match once per distinct POSITION accessor (primitives often share one).
    const matches = new Map();
    const matchOf = (prim) => {
      const key = prim.attributes.POSITION;
      if (!matches.has(key)) {
        const pos = readAccessor(json, bin, key);
        const uv = readAccessor(json, bin, prim.attributes.TEXCOORD_0);
        const m = { pos, ...matchVertices(fbx, pos, uv), active: [] };
        // A shape key left on at export is already in these positions; take it
        // out so the new morph's 0 is the neutral mesh, not the exported one.
        for (const s of shapes) {
          if (have.has(s) || !fbx.shapes.has(s)) continue;
          const d = shapeDeltas(fbx, fbx.shapes.get(s), m);
          const res = residual(fbx, m);
          // Project the leftover offset onto the shape: ~1 means it was on. Other
          // edits (fit sliders, sculpting) add offsets the projection ignores.
          let num = 0, den = 0;
          for (const [i, v] of d) { for (let c = 0; c < 3; c++) { num += res[i * 3 + c] * v[c]; den += v[c] * v[c]; } }
          const wfit = den ? num / den : 0;
          if (wfit < 0.75 || wfit > 1.25) continue;
          for (const [i, v] of d) for (let c = 0; c < 3; c++) pos[i * 3 + c] -= v[c];
          m.active.push({ shape: s, weight: +wfit.toFixed(2) });
        }
        matches.set(key, m);
      }
      return matches.get(key);
    };
    const tileOf = (k) => `${Math.floor(uv1[k * 2 + 1])}_${Math.floor(uv1[k * 2])}`;
    let tiles = [...want.tiles];
    if (all && uv1) {
      const occ = new Set();
      for (let k = 0; k < fbx.corners.length; k++) occ.add(tileOf(k));
      if (occ.size > 1) tiles = [...new Set([...tiles, ...occ])];
    }
    const entry = { node: node.name, morphs: [], notes: [] };
    if (tiles.length && !uv1) { entry.notes.push(`FBX has no UV set ${uvSet}; tiles ${tiles.join(", ")} not baked`); tiles = []; }
    if (tiles.length) {
      const split = splitTiles(json, bin, w, mesh, fbx, matchOf, tileOf, new Set(tiles));
      for (const t of tiles.sort()) {
        if (split.faces.get(t)) entry.morphs.push({ name: `UV tile ${t}`, faces: split.faces.get(t), kind: "material" });
        else entry.notes.push(`UV tile ${t}: no face of this mesh is in that tile; not baked`);
      }
    }
    for (const s of shapes.sort()) {
      if (have.has(s)) { if (!all) entry.notes.push(`${s} already present`); continue; }
      const shape = fbx.shapes.get(s);
      if (!shape) { entry.notes.push(`shape ${s} is not in the FBX mesh either`); continue; }
      const per = mesh.primitives.map((prim) => {
        const indices = []; const values = [];
        for (const [i, d] of shapeDeltas(fbx, shape, matchOf(prim))) { indices.push(i); values.push(...d); }
        return { indices, values };
      });
      const hit = per.reduce((n, p) => n + p.indices.length, 0);
      if (!hit) { entry.notes.push(`shape ${s} moves no vertex of this mesh; not baked`); continue; }
      let k = 0;
      appendMorph(json, w, mesh, s, () => per[k++]);
      have.add(s); entry.morphs.push({ name: s, vertices: hit });
    }
    // Rebased meshes get new position accessors (appended; old ones stay).
    for (const [key, m] of matches) {
      if (!m.active.length) continue;
      const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < m.pos.length; k++) { min[k % 3] = Math.min(min[k % 3], m.pos[k]); max[k % 3] = Math.max(max[k % 3], m.pos[k]); }
      json.accessors.push({ bufferView: w.view(Float32Array.from(m.pos)), componentType: 5126, type: "VEC3", count: m.pos.length / 3, min, max });
      const next = json.accessors.length - 1;
      for (const prim of mesh.primitives) if (prim.attributes.POSITION === key) prim.attributes.POSITION = next;
      entry.activeAtExport = m.active;
      // Start the morph where the export had it, so nothing looks different.
      const names = targetNames(mesh);
      for (const a of m.active) { const i = names.indexOf(a.shape); if (i >= 0) mesh.weights[i] = 1; }
      entry.notes.push(`export had ${m.active.map((a) => a.shape).join(", ")} on; base rebased to the neutral mesh, morph weight starts at 1`);
    }
    entry.match = [...matches.values()].map((m) => ({ vertices: m.corner.length, unmatched: m.missing, byPosition: m.byPosition, medianMm: +(m.median * 1000).toFixed(3), p99mm: +(m.p99 * 1000).toFixed(3) }));
    for (const m of entry.match) {
      // Shape keys active at export move vertices by centimetres, so position
      // only breaks UV ties; a mesh mostly matched by position is a different
      // mesh than the FBX one.
      if (m.unmatched > m.vertices * 0.01 || m.byPosition > m.vertices * 0.1) throw new Error(`${node.name}: FBX does not match the VRM mesh (${m.unmatched} unmatched, ${m.byPosition} matched by position only); use the FBX this VRM was exported from`);
    }
    if (entry.morphs.length || entry.notes.length) summary.meshes.push(entry);
  });
  for (const [name, want] of plan) {
    if (!json.nodes.some((n) => n.name === name && n.mesh !== undefined) && (want.tiles.size || want.shapes.size)) {
      summary.skipped.push({ node: name, reason: "no mesh of that name in the VRM (the export left it out)" });
    }
  }
  const newBin = w.finish();
  const head = Buffer.alloc(8);
  head.writeUInt32LE(newBin.length, 0); head.writeUInt32LE(0x004e4942, 4);
  return { json, rest: Buffer.concat([head, newBin, tail]), summary };
}

// ─── CLI ────────────────────────────────────────────────────────────────────

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2);
    if (k === "all") out.all = true; else out[k] = argv[++i];
  }
  return out;
}

/** Outputs must not be an input or each other: by resolved path and, for
 *  existing files, by file identity (hard links). */
export function guardOutputs(inputs, outputs) {
  const id = (p) => { const st = statSync(p); return `${st.dev}:${st.ino}`; };
  const seen = new Map();
  for (const p of inputs) { seen.set(path.resolve(realpathSync(p)), "input"); seen.set(id(p), "input"); }
  for (const p of outputs) {
    const dir = realpathSync(path.dirname(path.resolve(p)));
    const resolved = existsSync(p) ? path.resolve(realpathSync(p)) : path.join(dir, path.basename(p));
    const keys = [resolved, ...(existsSync(p) ? [id(p)] : [])];
    for (const k of keys) if (seen.has(k)) throw new Error(`output ${p} must not overwrite an ${seen.get(k)}`);
    for (const k of keys) seen.set(k, "other output");
  }
}

export function runBake(a) {
  for (const k of ["fbx", "vrm", "out"]) if (!a[k]) throw new Error(`--${k} is required`);
  if (!a.report && !a.all) throw new Error("give --report (bake what the importer found missing) or --all");
  guardOutputs([a.vrm, a.fbx, a.report].filter(Boolean), [a.out, a.summary].filter(Boolean));
  const glb = readGlb(readFileSync(a.vrm));
  const fbxMeshes = readFbxMeshes(readFileSync(a.fbx));
  const plan = a.report ? planFromReport(JSON.parse(readFileSync(a.report, "utf8"))) : new Map();
  const { json, rest, summary } = bake({ glb, fbxMeshes, plan, all: !!a.all, uvSet: a.uv ? Number(a.uv) : 1 });
  writeFileSync(a.out, writeGlb(json, rest));
  if (a.summary) writeFileSync(a.summary, JSON.stringify(summary, null, 2));
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  try {
    const s = runBake(args(process.argv.slice(2)));
    for (const m of s.meshes) {
      console.log(`${m.node}: ${m.morphs.map((x) => (x.kind === "material" ? `${x.name} (${x.faces} faces)` : `${x.name} (${x.vertices})`)).join(", ") || "nothing new"}`);
      for (const n of m.notes) console.log(`  note: ${n}`);
    }
    for (const k of s.reattached) console.log(`reattached ${k.node}: its mesh ${k.mesh} was in the file but unlinked`);
    for (const k of s.skipped) console.log(`skipped ${k.node}: ${k.reason}`);
  } catch (e) {
    console.error(`bake-vrm-morphs: ${e.message}`);
    process.exit(1);
  }
}
