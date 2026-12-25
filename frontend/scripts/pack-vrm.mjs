#!/usr/bin/env node
// Pack a finished VRM/GLB for the viewer: a much smaller download and far less
// graphics memory, with the same names, numbers, saved looks and presets.
//
//   node scripts/pack-vrm.mjs master.vrm packed.vrm [options]
//
//   --uastc REGEX          pictures (by name) that need the finer, larger format:
//                          skin, faces, eyes and near-black weaves. Normal maps
//                          always get it; everything else gets the small one.
//   --max-texture N        scale larger pictures down to N (default 2048)
//   --decimate "MESH=R"    keep about R (0-1) of that mesh's triangles; repeatable
//   --decimate-error E     how far a decimated surface may move (default 0.05)
//   --toktx PATH           KTX-Software's toktx; else $TOKTX, then PATH, then a
//                          pinned copy downloaded once to ~/.cache (Linux x64)
//
// Packing is the last step and is lossy: keep the master, make every later edit
// there and pack it again. The packed file names its master in
// asset.extras.packedFrom (sha256).
//
// Steps: empty meshes no node draws, drop shape-key normals that are all zero,
// decimate, scale pictures, compact (compact-vrm.mjs), turn pictures into KTX2,
// compress geometry with EXT_meshopt_compression. Then the result is unpacked
// with the viewer's own decoder and compared with what went in.

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readAccessor } from "./bake-vrm-morphs.mjs";
import { compact, readGlb, resizer, writeGlb } from "./compact-vrm.mjs";

const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const ARRAY = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const NORMALIZED_MAX = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
const MESHOPT = "EXT_meshopt_compression", BASIS = "KHR_texture_basisu";

const bytesOf = (t) => Buffer.from(t.buffer, t.byteOffset, t.byteLength);
const viewBytes = ({ json, bin }, i) => {
  const v = json.bufferViews[i];
  return bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
};
const needExtension = (json, name) => {
  for (const k of ["extensionsUsed", "extensionsRequired"]) json[k] = [...new Set([...(json[k] ?? []), name])];
};

/** Collects new data for the end of a file's buffer. */
function appender(glb) {
  const chunks = [glb.bin];
  let length = glb.bin.length;
  return {
    view(bytes) {
      const pad = (4 - (length % 4)) % 4;
      if (pad) { chunks.push(Buffer.alloc(pad)); length += pad; }
      glb.json.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
      chunks.push(bytes); length += bytes.length;
      return glb.json.bufferViews.length - 1;
    },
    accessor(data, fields) {
      glb.json.accessors.push({ bufferView: this.view(bytesOf(data)), ...fields });
      return glb.json.accessors.length - 1;
    },
    done() {
      glb.bin = Buffer.concat(chunks);
      glb.json.buffers[0].byteLength = glb.bin.length;
    },
  };
}

/** Empty meshes no node uses, and the materials only they used. Their numbers
 *  and names stay, so nothing that counts meshes or materials shifts. */
export function emptyUndrawn(glb) {
  const { json } = glb, out = appender(glb), emptied = [];
  const drawn = new Set((json.nodes ?? []).map((n) => n.mesh));
  let stub;
  json.meshes.forEach((mesh, i) => {
    if (drawn.has(i)) return;
    stub ??= out.accessor(new Float32Array(9), { componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [0, 0, 0] });
    const { material } = mesh.primitives[0];
    json.meshes[i] = { name: mesh.name, primitives: [{ attributes: { POSITION: stub }, ...(material !== undefined && { material }) }] };
    emptied.push(mesh.name ?? `#${i}`);
  });
  out.done();
  const seen = new Set(json.meshes.flatMap((m, i) => (drawn.has(i) ? m.primitives.map((p) => p.material) : [])));
  json.materials?.forEach((material, i) => {
    if (seen.has(i)) return;
    json.materials[i] = { name: material.name };
    const vrm0 = json.extensions?.VRM?.materialProperties?.[i];
    if (vrm0) vrm0.textureProperties = {};
  });
  return emptied;
}

/** A piece whose shape keys never turn a normal doesn't need to store that.
 *  Each stored key costs graphics memory for every vertex, zeros included. */
export function dropStillNormals({ json, bin }) {
  const cache = new Map();
  const read = (a) => cache.get(a) ?? cache.set(a, readAccessor(json, bin, a)).get(a);
  let pieces = 0;
  for (const mesh of json.meshes) for (const p of mesh.primitives) {
    if (!p.targets?.some((t) => t.NORMAL !== undefined)) continue;
    const vertices = p.indices === undefined
      ? Array.from({ length: json.accessors[p.attributes.POSITION].count }, (_, v) => v)
      : [...new Set(read(p.indices))];
    const turns = p.targets.some((t) => {
      if (t.NORMAL === undefined) return false;
      const d = read(t.NORMAL);
      return vertices.some((v) => d[v * 3] || d[v * 3 + 1] || d[v * 3 + 2]);
    });
    if (turns) continue;
    for (const t of p.targets) delete t.NORMAL;
    pieces++;
  }
  return pieces;
}

/** Fewer triangles for one mesh, keeping its shading, picture seams and shape keys. */
export async function decimate(glb, name, ratio, maxError = 0.05) {
  const { MeshoptSimplifier } = await import("meshoptimizer");
  await MeshoptSimplifier.ready;
  const { json, bin } = glb;
  const mesh = json.meshes.find((m) => m.name === name);
  if (!mesh) throw new Error(`no mesh named "${name}"`);
  const out = appender(glb);
  let before = 0, after = 0;
  for (const p of mesh.primitives) {
    if ((p.mode ?? 4) !== 4 || p.indices === undefined) throw new Error(`"${name}" isn't an indexed triangle mesh`);
    const index = Uint32Array.from(readAccessor(json, bin, p.indices));
    const position = readAccessor(json, bin, p.attributes.POSITION), count = position.length / 3;
    const guides = [["NORMAL", 3, 0.35], ["TEXCOORD_0", 2, 0.5], ["COLOR_0", 3, 0.2]]
      .filter(([k]) => p.attributes[k] !== undefined)
      .map(([k, n, weight]) => ({ data: readAccessor(json, bin, p.attributes[k]), width: WIDTH[json.accessors[p.attributes[k]].type], n, weight }));
    const stride = guides.reduce((sum, g) => sum + g.n, 0);
    const attributes = new Float32Array(count * stride);
    for (let v = 0; v < count; v++) {
      let at = v * stride;
      for (const g of guides) for (let c = 0; c < g.n; c++) attributes[at++] = g.data[v * g.width + c];
    }
    const target = Math.floor((index.length * ratio) / 3) * 3;
    const [kept] = stride
      ? MeshoptSimplifier.simplifyWithAttributes(index, position, 3, attributes, stride, guides.flatMap((g) => Array(g.n).fill(g.weight)), null, target, maxError)
      : MeshoptSimplifier.simplify(index, position, 3, target, maxError);

    const place = new Map();
    for (const v of kept) if (!place.has(v)) place.set(v, place.size);
    const vertices = [...place.keys()];
    const subset = (a) => {
      const { bufferView: _v, byteOffset: _o, sparse: _s, min, max: _m, ...fields } = json.accessors[a];
      const width = WIDTH[fields.type], from = readAccessor(json, bin, a);
      const scale = fields.normalized ? NORMALIZED_MAX[fields.componentType] : 1; // readAccessor divides these
      const data = new ARRAY[fields.componentType](vertices.length * width);
      vertices.forEach((v, k) => {
        for (let c = 0; c < width; c++) data[k * width + c] = scale === 1 ? from[v * width + c] : Math.round(from[v * width + c] * scale);
      });
      const bounds = min && { min: Array(width).fill(Infinity), max: Array(width).fill(-Infinity) };
      if (bounds) data.forEach((x, k) => {
        bounds.min[k % width] = Math.min(bounds.min[k % width], x);
        bounds.max[k % width] = Math.max(bounds.max[k % width], x);
      });
      return out.accessor(data, { ...fields, count: vertices.length, ...bounds });
    };
    for (const set of [p.attributes, ...(p.targets ?? [])]) for (const k of Object.keys(set)) set[k] = subset(set[k]);
    p.indices = out.accessor(Uint32Array.from(kept, (v) => place.get(v)), { componentType: 5125, count: kept.length, type: "SCALAR" });
    before += index.length / 3; after += kept.length / 3;
  }
  out.done();
  return { before, after };
}

// ─── Pictures ───────────────────────────────────────────────────────────────

/** Pictures that hold measurements instead of colors, and which are normal maps. */
export function pictureKinds(json) {
  const linear = new Set(), normal = new Set();
  const mark = (texture, ...sets) => {
    const image = json.textures?.[texture]?.source;
    if (image !== undefined) for (const s of sets) s.add(image);
  };
  for (const m of json.materials ?? []) {
    mark(m.normalTexture?.index, linear, normal);
    mark(m.occlusionTexture?.index, linear);
    mark(m.pbrMetallicRoughness?.metallicRoughnessTexture?.index, linear);
  }
  for (const m of json.extensions?.VRM?.materialProperties ?? []) {
    for (const [slot, texture] of Object.entries(m.textureProperties ?? {})) {
      if (slot === "_BumpMap") mark(texture, linear, normal);
      else if (/_OutlineWidthTexture|_ReceiveShadow|_ShadingGrade|_UvAnimMask|_MetallicGlossMap/i.test(slot)) mark(texture, linear);
    }
  }
  return { linear, normal };
}

/** Replace every picture with what `encode` returns for it (KTX2, or null to leave it). */
export async function packPictures(glb, encode, { uastc = null, onPicture = () => {} } = {}) {
  const { json } = glb, { linear, normal } = pictureKinds(json);
  const packed = new Map(), queue = [...(json.images ?? []).entries()].filter(([, im]) => im.bufferView !== undefined);
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [i, im] = next, bytes = viewBytes(glb, im.bufferView);
      const fine = normal.has(i) || !!uastc?.test(im.name ?? "");
      const ktx = await encode(bytes, { linear: linear.has(i), fine });
      if (!ktx) continue;
      packed.set(i, ktx);
      onPicture({ name: im.name ?? `#${i}`, fine, before: bytes.length, after: ktx.length });
    }
  }));
  if (!packed.size) return;
  const out = appender(glb);
  for (const [i, ktx] of [...packed].sort(([a], [b]) => a - b)) {
    json.images[i].bufferView = out.view(ktx);
    json.images[i].mimeType = "image/ktx2";
  }
  out.done();
  for (const t of json.textures ?? []) {
    if (!packed.has(t.source)) continue;
    t.extensions = { ...t.extensions, [BASIS]: { source: t.source } };
    delete t.source;
  }
  needExtension(json, BASIS);
}

const KTX = {
  dir: "KTX-Software-4.4.2-Linux-x86_64",
  url: "https://github.com/KhronosGroup/KTX-Software/releases/download/v4.4.2/KTX-Software-4.4.2-Linux-x86_64.tar.bz2",
  sha256: "a8781bad05f9624edbf910b7f258cd0a4ba7d3e63b49ecc0a0ab440bf6a0a245",
};

/** Path of a usable toktx, downloading the pinned release when there is none. */
export async function findToktx(given = process.env.TOKTX) {
  if (given) return given;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) if (dir && existsSync(join(dir, "toktx"))) return join(dir, "toktx");
  const root = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "bawthub");
  const tool = join(root, KTX.dir, "bin", "toktx");
  if (existsSync(tool)) return tool;
  if (process.platform !== "linux" || process.arch !== "x64") throw new Error("install KTX-Software 4.4 and pass --toktx PATH");
  console.log(`downloading ${KTX.dir}`);
  const response = await fetch(KTX.url);
  if (!response.ok) throw new Error(`KTX-Software download failed: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(archive).digest("hex") !== KTX.sha256) throw new Error("the KTX-Software download doesn't match its pinned checksum");
  mkdirSync(root, { recursive: true });
  const tmp = mkdtempSync(join(root, "ktx-"));
  try {
    writeFileSync(join(tmp, "ktx.tar.bz2"), archive);
    // Python unpacks bzip2 by itself; tar needs a program many containers lack.
    execFileSync("python3", ["-I", "-m", "tarfile", "--filter", "data", "-e", join(tmp, "ktx.tar.bz2"), tmp]);
    if (!existsSync(tool)) renameSync(join(tmp, KTX.dir), join(root, KTX.dir));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  return tool;
}

/** An `encode` for packPictures that runs toktx. */
export async function ktxEncoder(toktx) {
  const { default: sharp } = await import("sharp");
  const run = promisify(execFile);
  const env = { ...process.env, LD_LIBRARY_PATH: [join(toktx, "../../lib"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter) };
  return async (bytes, { linear, fine }) => {
    const { width, height } = await sharp(bytes).metadata();
    if (Math.max(width, height) <= 4) return null; // a blank placeholder
    // Graphics chips store compressed pictures in blocks of 4 by 4.
    const [w, h] = [width, height].map((n) => Math.max(4, Math.round(n / 4) * 4));
    const clear = !(await sharp(bytes).stats()).isOpaque;
    let image = sharp(bytes).toColourspace("srgb");
    if (w !== width || h !== height) image = image.resize(w, h, { fit: "fill", kernel: "lanczos3" });
    image = clear ? image.ensureAlpha() : image.removeAlpha();
    const dir = mkdtempSync(join(tmpdir(), "pack-vrm-"));
    try {
      const png = join(dir, "in.png"), ktx = join(dir, "out.ktx2");
      await image.png().toFile(png);
      await run(toktx, [
        "--t2", "--genmipmap", "--assign_oetf", linear ? "linear" : "srgb", "--target_type", clear ? "RGBA" : "RGB",
        ...(fine
          ? ["--encode", "uastc", "--uastc_quality", "2", "--uastc_rdo_l", "1", "--zcmp", "18"]
          : ["--encode", "etc1s", "--clevel", "3", "--qlevel", "230"]),
        ktx, png,
      ], { env });
      const out = readFileSync(ktx);
      if (out.toString("latin1", 1, 7) !== "KTX 20" || out.readUInt32LE(20) !== w || out.readUInt32LE(24) !== h) throw new Error("toktx wrote an unexpected picture");
      return out;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
}

// ─── Geometry ───────────────────────────────────────────────────────────────

/** Bits kept per number, shared exponent. Kinds not listed stay exact. */
const BITS = { POSITION: 16, NORMAL: 10, TANGENT: 10, TEXCOORD: 15, WEIGHTS: 12, COLOR: 10, morph: 13 };

/** How each accessor is used: { kind, triangles }. An accessor used as two kinds
 *  keeps the more precise one. */
function accessorUses(json) {
  const uses = new Map();
  const add = (a, kind, triangles = false) => {
    if (a === undefined) return;
    const had = uses.get(a);
    if (!had) uses.set(a, { kind, triangles });
    else if (had.kind !== kind) had.kind = BITS[kind] && BITS[had.kind] ? (BITS[kind] > BITS[had.kind] ? kind : had.kind) : "exact";
    else had.triangles &&= triangles;
  };
  for (const mesh of json.meshes ?? []) for (const p of mesh.primitives) {
    add(p.indices, "index", (p.mode ?? 4) === 4);
    for (const [k, a] of Object.entries(p.attributes)) add(a, k.replace(/_\d+$/, ""));
    for (const t of p.targets ?? []) for (const a of Object.values(t)) add(a, "morph");
  }
  json.accessors?.forEach((_, i) => { if (!uses.has(i)) uses.set(i, { kind: "exact", triangles: false }); });
  return uses;
}

/** Compress mesh data. Decoded, every number has the type it had before, because
 *  viewer code reads float skin weights and positions directly. */
export async function packGeometry({ json: source, bin }) {
  const { MeshoptEncoder } = await import("meshoptimizer");
  await MeshoptEncoder.ready;
  const json = structuredClone(source);
  const users = new Map(); // view -> how each accessor reads it
  const use = (view, entry) => { if (view !== undefined) users.set(view, [...(users.get(view) ?? []), entry]); };
  for (const [i, { kind, triangles }] of accessorUses(json)) {
    const a = json.accessors[i], element = ARRAY[a.componentType].BYTES_PER_ELEMENT * WIDTH[a.type];
    use(a.bufferView, { kind, triangles, componentType: a.componentType, count: a.count, stride: element, offset: a.byteOffset ?? 0 });
    if (!a.sparse) continue;
    const { count, indices, values } = a.sparse;
    use(indices.bufferView, { kind: "index", triangles: false, componentType: indices.componentType, count, stride: ARRAY[indices.componentType].BYTES_PER_ELEMENT, offset: indices.byteOffset ?? 0 });
    use(values.bufferView, { kind, triangles: false, componentType: a.componentType, count, stride: element, offset: values.byteOffset ?? 0 });
  }

  const chunks = [];
  let length = 0, unpacked = 0;
  const store = (bytes) => {
    const pad = (4 - (length % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); length += pad; }
    const at = length;
    chunks.push(Buffer.from(bytes)); length += bytes.length;
    return at;
  };
  const encode = (raw, list, byteStride) => {
    const [{ stride, count, componentType }] = list;
    const whole = list.every((u) => u.offset === 0 && u.stride === stride && u.count === count && u.componentType === componentType);
    if (!whole || raw.length !== stride * count || (byteStride && byteStride !== stride) || raw.length < 256) return null;
    const indices = list.every((u) => u.kind === "index");
    if (!indices && list.some((u) => u.kind === "index")) return null;
    if (indices ? stride < 2 : stride % 4 !== 0 || stride > 256) return null;
    const mode = !indices ? "ATTRIBUTES" : list.every((u) => u.triangles) && count % 3 === 0 ? "TRIANGLES" : "INDICES";
    const bits = componentType === 5126 && !indices ? list.map((u) => BITS[u.kind]) : [undefined];
    const lossy = bits.every(Boolean);
    const data = lossy ? MeshoptEncoder.encodeFilterExp(new Float32Array(raw.slice().buffer), count, stride, Math.max(...bits), "SharedComponent") : raw;
    const packed = MeshoptEncoder.encodeGltfBuffer(data, count, stride, mode);
    if (packed.length >= raw.length) return null;
    return { packed, extension: { buffer: 0, byteLength: packed.length, byteStride: stride, count, mode, ...(lossy && { filter: "EXPONENTIAL" }) } };
  };
  json.bufferViews = source.bufferViews.map((view, i) => {
    const raw = new Uint8Array(viewBytes({ json: source, bin }, i)), list = users.get(i);
    const done = list && encode(raw, list, view.byteStride);
    if (!done) return { ...view, buffer: 0, byteOffset: store(raw) };
    done.extension.byteOffset = store(done.packed);
    const byteOffset = unpacked;
    unpacked += Math.ceil(raw.length / 4) * 4;
    return { ...view, buffer: 1, byteOffset, extensions: { ...view.extensions, [MESHOPT]: done.extension } };
  });
  const out = Buffer.concat([...chunks, Buffer.alloc((4 - (length % 4)) % 4)]);
  json.buffers = [{ byteLength: out.length }];
  if (unpacked) {
    // Where the data would sit unpacked; the viewer never reads it.
    json.buffers.push({ byteLength: unpacked, extensions: { [MESHOPT]: { fallback: true } } });
    needExtension(json, MESHOPT);
  }
  return { json, bin: out };
}

/** Undo packGeometry with the decoder the viewer uses. */
export async function unpackGeometry({ json: source, bin }) {
  const { MeshoptDecoder } = await import("three/examples/jsm/libs/meshopt_decoder.module.js");
  await MeshoptDecoder.ready;
  const json = structuredClone(source), chunks = [];
  let length = 0;
  json.bufferViews = source.bufferViews.map((view, i) => {
    const x = view.extensions?.[MESHOPT];
    let bytes = x ? new Uint8Array(x.count * x.byteStride) : viewBytes({ json: source, bin }, i);
    if (x) MeshoptDecoder.decodeGltfBuffer(bytes, x.count, x.byteStride, bin.subarray(x.byteOffset, x.byteOffset + x.byteLength), x.mode, x.filter);
    bytes = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
    const byteOffset = length;
    chunks.push(bytes); length += bytes.length;
    return { buffer: 0, byteOffset, byteLength: view.byteLength, ...(view.byteStride && { byteStride: view.byteStride }) };
  });
  json.buffers = [{ byteLength: length }];
  return { json, bin: Buffer.concat(chunks) };
}

const without = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** Throw unless `packed` unpacks to `before`, within the precision each kind keeps. */
export async function verifyGeometry(before, packed) {
  const after = await unpackGeometry(packed);
  const rest = (json) => JSON.stringify(without(json, ["bufferViews", "buffers", "extensionsUsed", "extensionsRequired"]));
  if (rest(before.json) !== rest(after.json)) throw new Error("verify: packing changed more than the data");
  before.json.images?.forEach((im, i) => {
    if (im.bufferView !== undefined && !viewBytes(before, im.bufferView).equals(viewBytes(after, im.bufferView))) throw new Error(`verify: picture ${i} changed`);
  });
  let largestMove = 0;
  for (const [i, { kind, triangles }] of accessorUses(before.json)) {
    const x = readAccessor(before.json, before.bin, i), y = readAccessor(after.json, after.bin, i);
    if (triangles) {
      // A triangle may come back starting at another corner, never turned over.
      for (let t = 0; t < x.length; t += 3) {
        if (![0, 1, 2].some((s) => [0, 1, 2].every((c) => x[t + c] === y[t + ((c + s) % 3)]))) throw new Error(`verify: triangle ${t / 3} of accessor ${i} changed`);
      }
      continue;
    }
    let size = 0, moved = 0;
    for (let k = 0; k < x.length; k++) { size = Math.max(size, Math.abs(x[k])); moved = Math.max(moved, Math.abs(x[k] - y[k])); }
    const allowed = BITS[kind] && before.json.accessors[i].componentType === 5126 ? size * 2 ** (2 - BITS[kind]) : 0;
    if (!(moved <= allowed)) throw new Error(`verify: accessor ${i} (${kind}) moved ${moved}, more than ${allowed}`);
    if (kind === "POSITION" || kind === "morph") largestMove = Math.max(largestMove, moved);
  }
  return { largestMove };
}

/** What saved looks and VRM bindings point at; packing must leave it alone. */
function bindings(json) {
  const drawn = new Set((json.nodes ?? []).map((n) => n.mesh));
  const vrm0 = json.extensions?.VRM;
  return JSON.stringify([
    json.nodes, json.skins?.map((s) => s.joints), json.scenes, json.extras,
    json.meshes?.map((m, i) => [m.name, drawn.has(i) && [m.weights, m.extras, m.primitives.map((p) => [p.material, p.extras, p.targets?.length])]]),
    json.materials?.map((m) => m.name), json.textures?.length, json.images?.map((im) => im.name),
    { ...json.extensions, ...(vrm0 && { VRM: without(vrm0, ["materialProperties"]) }) },
  ]);
}

/** Pack a parsed GLB. `encode` turns one picture into KTX2; `log` gets progress lines. */
export async function pack(source, { encode, uastc = null, maxTexture = 2048, decimations = [], decimateError = 0.05, log = () => {} }) {
  let glb = { json: structuredClone(source.json), bin: Buffer.from(source.bin) };
  if ([BASIS, MESHOPT].some((e) => glb.json.extensionsUsed?.includes(e))) throw new Error("this file is already packed; pack its master instead");
  const mb = () => `${(glb.bin.length / 1e6).toFixed(1)} MB`;
  log(`start: ${mb()}`);
  const emptied = emptyUndrawn(glb);
  const pieces = dropStillNormals(glb);
  for (const [name, ratio] of decimations) {
    const { before, after } = await decimate(glb, name, ratio, decimateError);
    log(`${name}: ${before} -> ${after} triangles`);
  }
  glb = await compact(glb, { resizeImage: await resizer(maxTexture) });
  log(`undrawn meshes emptied (${emptied.join(", ") || "none"}), ${pieces} pieces without still normals, pictures up to ${maxTexture}: ${mb()}`);
  await packPictures(glb, encode, {
    uastc,
    onPicture: (p) => { if (p.before > 3e5) log(`  ${p.name}: ${(p.before / 1e6).toFixed(2)} -> ${(p.after / 1e6).toFixed(2)} MB ${p.fine ? "uastc" : "etc1s"}`); },
  });
  glb = await compact(glb);
  log(`pictures packed: ${mb()}`);
  const before = glb;
  glb = await packGeometry(before);
  const { largestMove } = await verifyGeometry(before, glb);
  if (bindings(source.json) !== bindings(glb.json)) throw new Error("verify: a name, node, VRM entry or saved control changed");
  log(`geometry packed: ${mb()}; unpacked again it matches, largest move ${(largestMove * 1000).toFixed(3)} mm`);
  return glb;
}

async function main(argv) {
  const files = [], options = { decimations: [] };
  let toktx, bad = false;
  for (let i = 0; i < argv.length; i++) {
    const value = () => argv[++i];
    if (argv[i] === "--uastc") options.uastc = new RegExp(value());
    else if (argv[i] === "--max-texture") bad ||= !((options.maxTexture = Number(value())) >= 64);
    else if (argv[i] === "--decimate-error") bad ||= !((options.decimateError = Number(value())) > 0);
    else if (argv[i] === "--toktx") toktx = value();
    else if (argv[i] === "--decimate") {
      const [, name, ratio] = /^(.+)=([\d.]+)$/.exec(value() ?? "") ?? [];
      bad ||= !(ratio > 0 && ratio < 1);
      options.decimations.push([name, Number(ratio)]);
    } else if (argv[i].startsWith("--")) bad = true;
    else files.push(argv[i]);
  }
  if (bad || files.length !== 2) {
    console.error('usage: pack-vrm.mjs master.vrm packed.vrm [--uastc REGEX] [--max-texture N] [--decimate "MESH=RATIO"]... [--decimate-error E] [--toktx PATH]');
    return 2;
  }
  if (existsSync(files[1]) && realpathSync(files[0]) === realpathSync(files[1])) throw new Error("write the packed file somewhere else; the master must stay");
  const input = readFileSync(files[0]);
  const out = await pack(readGlb(input), { ...options, encode: await ktxEncoder(await findToktx(toktx)), log: console.log });
  const { asset } = out.json, sha = createHash("sha256").update(input).digest("hex");
  asset.extras = { ...asset.extras, packedFrom: sha };
  const bytes = writeGlb(out);
  writeFileSync(files[1], bytes);
  console.log(`${files[1]}: ${(input.length / 1e6).toFixed(1)} -> ${(bytes.length / 1e6).toFixed(1)} MB, master ${sha.slice(0, 12)}`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => { console.error(`pack-vrm: ${error.message}`); return 1; });
}
