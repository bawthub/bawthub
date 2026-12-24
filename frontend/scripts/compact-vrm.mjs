#!/usr/bin/env node
// Take the dead weight out of an edited VRM/GLB without changing what it shows.
//
// Model edits append (new meshes, morphs, textures) and repoint, so the data
// they replaced stays in the file: every visit downloads it and holds it in
// memory. Run this as the last step of any edit, before `avatar-model swap`.
//
//   node scripts/compact-vrm.mjs in.vrm out.vrm [--max-texture 2048] [--check]
//
// - drops accessors and buffer views nothing uses, and stores identical data once
// - stores a shape key that moves few vertices as just those vertices
// - blanks images no material, style layer, particle or VRM entry uses
// - --max-texture N scales larger images down to N (the only lossy step, off
//   unless asked for; compare renders before publishing)
// - --check writes nothing; exits 1 when the file carries much dead data
//
// Node, mesh, morph, material, texture and image numbers and names never
// change, so VRM bindings, saved looks and presets keep working. The result is
// read back and every value compared with the source before it is written.

import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readGlb as readGlbRest, writeGlb as writeGlbRest } from "./vrchat-controls.mjs";
import { readAccessor } from "./bake-vrm-morphs.mjs";

const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
// A valid 1x1 transparent PNG, for image entries that must keep their number.
const BLANK_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** { json, bin } of a GLB; `bin` is its one data chunk. */
export function readGlb(buf) {
  const { json, rest } = readGlbRest(buf);
  if (rest.length < 8 || rest.readUInt32LE(4) !== 0x004e4942) throw new Error("GLB has no BIN chunk");
  return { json, bin: rest.subarray(8, 8 + rest.readUInt32LE(0)) };
}

export function writeGlb({ json, bin }) {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(bin.length, 0);
  head.writeUInt32LE(0x004e4942, 4);
  return writeGlbRest(json, Buffer.concat([head, bin]));
}

/** Every place an accessor number is stored, as [holder, key] slots. */
function accessorSlots(json) {
  const slots = [];
  const add = (o, k) => { if (o && Number.isInteger(o[k])) slots.push([o, k]); };
  for (const mesh of json.meshes ?? []) for (const p of mesh.primitives) {
    add(p, "indices");
    for (const k of Object.keys(p.attributes)) add(p.attributes, k);
    for (const t of p.targets ?? []) for (const k of Object.keys(t)) add(t, k);
  }
  for (const s of json.skins ?? []) add(s, "inverseBindMatrices");
  for (const a of json.animations ?? []) for (const s of a.samplers) { add(s, "input"); add(s, "output"); }
  for (const n of json.nodes ?? []) {
    const at = n.extensions?.EXT_mesh_gpu_instancing?.attributes;
    for (const k of Object.keys(at ?? {})) add(at, k);
  }
  return slots;
}

// Compression that keeps its own buffer references; this tool doesn't rewrite it.
const UNSUPPORTED = ["KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_meshopt_compression"];

/** Texture numbers in use anywhere: materials, VRM 0 lists and our extras. A
 *  whole number under any texture-like key counts, so an unfamiliar block can
 *  only keep too much, never lose a texture. */
export function usedTextures(json) {
  const used = new Set();
  const all = (v) => {
    if (Number.isInteger(v)) used.add(v);
    else if (v && typeof v === "object") for (const x of Object.values(v)) all(x);
  };
  const walk = (o, texture) => {
    if (Array.isArray(o)) { for (const v of o) walk(v, texture); return; }
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      if (k === "textureProperties") all(v); // VRM 0: { _MainTex: 3 }
      else if (Number.isInteger(v) && (/texture|^base$|^map$/i.test(k) || (texture && k === "index"))) used.add(v);
      else walk(v, texture || /texture|map$/i.test(k));
    }
  };
  for (const part of [json.materials, json.extensions, json.extras, json.nodes, json.scenes, json.meshes]) walk(part, false);
  return used;
}

function usedImages(json) {
  const used = new Set();
  for (const t of usedTextures(json)) {
    const tex = json.textures?.[t];
    if (!tex) continue;
    if (Number.isInteger(tex.source)) used.add(tex.source);
    for (const e of Object.values(tex.extensions ?? {})) if (Number.isInteger(e?.source)) used.add(e.source);
  }
  const thumb = json.extensions?.VRMC_vrm?.meta?.thumbnailImage; // an image, not a texture
  if (Number.isInteger(thumb)) used.add(thumb);
  return used;
}

const omit = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

const viewBytes = (json, bin, i) => {
  const v = json.bufferViews[i];
  return Buffer.from(bin.buffer, bin.byteOffset + (v.byteOffset ?? 0), v.byteLength);
};

/** Bytes nothing in the file refers to, and the total. */
export function deadBytes({ json, bin }) {
  const views = new Set();
  const accessors = new Set(accessorSlots(json).map(([o, k]) => o[k]));
  for (const i of accessors) {
    const a = json.accessors[i];
    if (a.bufferView !== undefined) views.add(a.bufferView);
    if (a.sparse) { views.add(a.sparse.indices.bufferView); views.add(a.sparse.values.bufferView); }
  }
  const images = usedImages(json);
  json.images?.forEach((im, i) => { if (im.bufferView !== undefined && images.has(i)) views.add(im.bufferView); });
  let live = 0;
  for (const v of views) live += json.bufferViews[v].byteLength;
  return { dead: Math.max(0, bin.byteLength - live), total: bin.byteLength };
}

function minMax(data, n) {
  const min = Array(n).fill(Infinity), max = Array(n).fill(-Infinity);
  for (let i = 0; i < data.length; i++) {
    const c = i % n;
    if (data[i] < min[c]) min[c] = data[i];
    if (data[i] > max[c]) max[c] = data[i];
  }
  return { min, max };
}

/** Compact a parsed GLB. `resizeImage(bytes, mime)` may return smaller bytes. */
export async function compact({ json: source, bin }, { resizeImage = null } = {}) {
  const blocked = (source.extensionsUsed ?? []).filter((e) => UNSUPPORTED.includes(e));
  if (blocked.length) throw new Error(`can't compact a file that uses ${blocked.join(", ")}`);
  if ((source.buffers ?? []).length !== 1) throw new Error("expected one embedded buffer");
  const json = structuredClone(source);

  const chunks = [], views = [], byKey = new Map();
  let length = 0;
  /** Store bytes once; `props` are the view's other fields (stride, target). */
  const store = (bytes, props = {}) => {
    const key = `${createHash("sha256").update(bytes).digest("hex")}:${JSON.stringify(props)}`;
    if (byKey.has(key)) return byKey.get(key);
    const pad = (4 - (length % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); length += pad; }
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength, ...props });
    chunks.push(bytes); length += bytes.byteLength;
    byKey.set(key, views.length - 1);
    return views.length - 1;
  };
  const keepView = (i) => {
    const props = omit(source.bufferViews[i], ["buffer", "byteOffset", "byteLength"]);
    return store(viewBytes(source, bin, i), props);
  };

  const morphs = new Set();
  for (const mesh of source.meshes ?? []) for (const p of mesh.primitives) {
    for (const t of p.targets ?? []) for (const a of Object.values(t)) morphs.add(a);
  }
  const slots = accessorSlots(json);
  // Drawn attributes stay as they are; only pure shape keys become sparse.
  const attributes = new Set();
  for (const mesh of source.meshes ?? []) for (const p of mesh.primitives) {
    for (const a of [...Object.values(p.attributes), p.indices]) attributes.add(a);
  }

  const accessors = [], newIndex = new Map(), accessorByKey = new Map();
  const moveAccessor = (i) => {
    if (newIndex.has(i)) return newIndex.get(i);
    const a = structuredClone(source.accessors[i]);
    const n = WIDTH[a.type];
    const sparseable = morphs.has(i) && !attributes.has(i) && a.componentType === 5126 && n === 3;
    let done = false;
    if (sparseable) {
      const data = readAccessor(source, bin, i);
      const moved = [];
      for (let v = 0; v < a.count; v++) if (data[v * 3] !== 0 || data[v * 3 + 1] !== 0 || data[v * 3 + 2] !== 0) moved.push(v);
      const wide = a.count > 65535;
      if (moved.length * (12 + (wide ? 4 : 2)) < a.count * 12) {
        delete a.bufferView; delete a.byteOffset; delete a.sparse;
        if (moved.length) {
          const at = wide ? new Uint32Array(moved) : new Uint16Array(moved);
          const values = new Float32Array(moved.length * 3);
          moved.forEach((v, k) => { for (let c = 0; c < 3; c++) values[k * 3 + c] = data[v * 3 + c]; });
          a.sparse = {
            count: moved.length,
            indices: { bufferView: store(Buffer.from(at.buffer)), componentType: wide ? 5125 : 5123 },
            values: { bufferView: store(Buffer.from(values.buffer)) },
          };
        }
        if (a.min) Object.assign(a, minMax(data, 3));
        done = true;
      }
    }
    if (!done) {
      if (a.bufferView !== undefined) a.bufferView = keepView(a.bufferView);
      if (a.sparse) {
        a.sparse.indices.bufferView = keepView(a.sparse.indices.bufferView);
        a.sparse.values.bufferView = keepView(a.sparse.values.bufferView);
      }
    }
    const key = JSON.stringify(a);
    if (!accessorByKey.has(key)) { accessorByKey.set(key, accessors.length); accessors.push(a); }
    newIndex.set(i, accessorByKey.get(key));
    return newIndex.get(i);
  };
  for (const [o, k] of slots) o[k] = moveAccessor(o[k]);

  const images = usedImages(source);
  const changedImages = new Set();
  for (const [i, im] of (json.images ?? []).entries()) {
    if (im.bufferView === undefined) continue;
    if (!images.has(i)) {
      im.bufferView = store(BLANK_PNG); im.mimeType = "image/png"; changedImages.add(i);
      continue;
    }
    const bytes = viewBytes(source, bin, im.bufferView);
    const smaller = resizeImage ? await resizeImage(bytes, im.mimeType) : null;
    if (smaller) { im.bufferView = store(smaller); changedImages.add(i); }
    else im.bufferView = keepView(im.bufferView);
  }

  json.accessors = accessors;
  json.bufferViews = views;
  const out = Buffer.concat([...chunks, Buffer.alloc((4 - (length % 4)) % 4)]);
  json.buffers = [{ ...json.buffers[0], byteLength: out.byteLength }];
  verify({ json: source, bin }, { json, bin: out }, changedImages);
  return { json, bin: out };
}

/** Throw unless `b` holds the same data as `a` in every place it is used. */
function verify(a, b, changedImages) {
  const from = accessorSlots(a.json), to = accessorSlots(b.json);
  if (from.length !== to.length) throw new Error("verify: a mesh, skin or animation lost data");
  const checked = new Set();
  from.forEach(([o, k], i) => {
    const x = o[k], y = to[i][0][to[i][1]];
    if (checked.has(`${x}:${y}`)) return;
    checked.add(`${x}:${y}`);
    const ax = a.json.accessors[x], ay = b.json.accessors[y];
    if (ax.count !== ay.count || ax.type !== ay.type || ax.componentType !== ay.componentType || !!ax.normalized !== !!ay.normalized) {
      throw new Error(`verify: accessor ${x} changed shape`);
    }
    const dx = readAccessor(a.json, a.bin, x), dy = readAccessor(b.json, b.bin, y);
    for (let n = 0; n < dx.length; n++) if (dx[n] !== dy[n] && !(Number.isNaN(dx[n]) && Number.isNaN(dy[n]))) throw new Error(`verify: accessor ${x} changed at ${n}`);
  });
  a.json.images?.forEach((im, i) => {
    if (im.bufferView === undefined || changedImages.has(i)) return;
    if (!viewBytes(a.json, a.bin, im.bufferView).equals(viewBytes(b.json, b.bin, b.json.images[i].bufferView))) throw new Error(`verify: image ${i} changed`);
  });
  const rest = (json) => JSON.stringify([
    omit(json, ["accessors", "bufferViews", "buffers", "images", "meshes", "skins", "animations", "nodes"]),
    json.nodes?.map((n) => omit(n, ["extensions"])),
  ]);
  if (rest(a.json) !== rest(b.json)) throw new Error("verify: something besides the data changed");
}

/** Scales an image down to `max` on its longer side; null when it already fits. */
export async function resizer(max) {
  const { default: sharp } = await import("sharp");
  return async (bytes, mime) => {
    const meta = await sharp(bytes).metadata();
    if (Math.max(meta.width, meta.height) <= max) return null;
    const img = sharp(bytes).resize(max, max, { fit: "inside", kernel: "lanczos3" });
    return mime === "image/jpeg"
      ? img.jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer()
      : img.png({ compressionLevel: 9 }).toBuffer();
  };
}

const MB = (n) => `${(n / 1e6).toFixed(1)} MB`;

async function main(argv) {
  const files = [], opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--max-texture") opts.max = Number(argv[++i]);
    else if (argv[i] === "--check") opts.check = true;
    else files.push(argv[i]);
  }
  if (files.length !== (opts.check ? 1 : 2) || ("max" in opts && !(opts.max >= 64))) {
    console.error("usage: compact-vrm.mjs in.vrm out.vrm [--max-texture N]\n       compact-vrm.mjs --check in.vrm");
    return 2;
  }
  const glb = readGlb(readFileSync(files[0]));
  const before = deadBytes(glb);
  console.log(`${files[0]}: ${MB(before.total)}, ${MB(before.dead)} unused`);
  if (opts.check) return before.dead > 2e6 && before.dead > before.total * 0.05 ? 1 : 0;
  const out = await compact(glb, { resizeImage: opts.max ? await resizer(opts.max) : null });
  writeFileSync(files[1], writeGlb(out));
  console.log(`${files[1]}: ${MB(out.bin.byteLength)}; every kept value matches the source`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
