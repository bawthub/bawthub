#!/usr/bin/env node
/**
 * optimize-vrm.mjs — VRM0-safe KTX2 texture compressor.
 *
 * gltf-transform / gltfpack DROP the VRM0 `VRM` extension (materials, blendshape
 * expressions, spring bones all reference textures/meshes BY INDEX inside that
 * opaque block). This tool instead edits the GLB in place: it re-encodes each
 * embedded texture to KTX2 via `toktx` WITHOUT reordering images/textures/meshes,
 * so every VRM index binding stays valid. The `VRM` block is copied byte-for-byte.
 *
 * Usage:
 *   node optimize-vrm.mjs <input.vrm> <output.vrm> [--max 1024] [--toktx <path>]
 *
 * Requires KTX-Software's `toktx` on PATH or via --toktx.
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

// ── args ──────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const positional = argv.filter((a) => !a.startsWith("--"));
const flag = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const [input, output] = positional;
if (!input || !output) {
  console.error("usage: node optimize-vrm.mjs <in.vrm> <out.vrm> [--max 1024] [--toktx <path>]");
  process.exit(2);
}
const MAX = parseInt(flag("max", "1024"), 10);
const TOKTX = flag("toktx", "toktx");

// ── GLB parse ────────────────────────────────────────────────────────────
const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942;  // 'BIN\0'
const align4 = (n) => (n + 3) & ~3;

function parseGlb(buf) {
  if (buf.readUInt32LE(0) !== GLB_MAGIC) throw new Error("not a GLB/VRM file");
  const total = buf.readUInt32LE(8);
  let off = 12, json = null, bin = null;
  while (off < total) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === CHUNK_JSON) json = data;
    else if (type === CHUNK_BIN) bin = data;
    off += 8 + len;
  }
  if (!json) throw new Error("no JSON chunk");
  return { gltf: JSON.parse(json.toString("utf8")), bin: bin ?? Buffer.alloc(0) };
}

function buildGlb(gltf, bin) {
  let jsonStr = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPad = align4(jsonStr.length) - jsonStr.length;
  if (jsonPad) jsonStr = Buffer.concat([jsonStr, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = align4(bin.length) - bin.length;
  const binPadded = binPad ? Buffer.concat([bin, Buffer.alloc(binPad, 0)]) : bin;
  const total = 12 + 8 + jsonStr.length + (binPadded.length ? 8 + binPadded.length : 0);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(GLB_MAGIC, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(total, 8);
  const jhead = Buffer.alloc(8);
  jhead.writeUInt32LE(jsonStr.length, 0);
  jhead.writeUInt32LE(CHUNK_JSON, 4);
  const parts = [head, jhead, jsonStr];
  if (binPadded.length) {
    const bhead = Buffer.alloc(8);
    bhead.writeUInt32LE(binPadded.length, 0);
    bhead.writeUInt32LE(CHUNK_BIN, 4);
    parts.push(bhead, binPadded);
  }
  return Buffer.concat(parts);
}

// ── image dimensions (PNG / JPEG) ───────────────────────────────────────────
function imageSize(buf) {
  // PNG
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  // JPEG: walk markers to a SOFn
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let o = 2;
    while (o < buf.length) {
      if (buf[o] !== 0xff) { o++; continue; }
      const m = buf[o + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { h: buf.readUInt16BE(o + 5), w: buf.readUInt16BE(o + 7) };
      }
      o += 2 + buf.readUInt16BE(o + 2);
    }
  }
  return null;
}

function capDims(w, h, max) {
  const scale = Math.min(1, max / Math.max(w, h));
  const clamp = (n) => Math.max(4, Math.floor((n * scale) / 4) * 4);
  return { w: clamp(w), h: clamp(h) };
}

// ── linear-slot detection (which images must NOT be treated as sRGB) ────────
// VRM0 MToon slots + core glTF slots that are data, not color.
const LINEAR_VRM_KEYS = /_BumpMap|_OutlineWidthTexture|_ReceiveShadow|_ShadingGrade|_UvAnimMask|_MetallicGlossMap/i;
const NORMAL_VRM_KEYS = /_BumpMap/i;

function classifyImages(gltf) {
  const nImages = (gltf.images || []).length;
  const cls = Array.from({ length: nImages }, () => ({ linear: false, normal: false }));
  const texImage = (t) => gltf.textures?.[t]?.source;
  const markTex = (tIdx, { linear, normal }) => {
    const img = texImage(tIdx);
    if (img == null || !cls[img]) return;
    if (linear) cls[img].linear = true;
    if (normal) { cls[img].normal = true; cls[img].linear = true; }
  };
  // core glTF material slots
  for (const m of gltf.materials || []) {
    if (m.normalTexture) markTex(m.normalTexture.index, { normal: true });
    if (m.occlusionTexture) markTex(m.occlusionTexture.index, { linear: true });
    if (m.pbrMetallicRoughness?.metallicRoughnessTexture)
      markTex(m.pbrMetallicRoughness.metallicRoughnessTexture.index, { linear: true });
  }
  // VRM0 MToon materialProperties
  for (const mp of gltf.extensions?.VRM?.materialProperties || []) {
    for (const [key, tIdx] of Object.entries(mp.textureProperties || {})) {
      if (NORMAL_VRM_KEYS.test(key)) markTex(tIdx, { normal: true });
      else if (LINEAR_VRM_KEYS.test(key)) markTex(tIdx, { linear: true });
    }
  }
  return cls;
}

// ── main ────────────────────────────────────────────────────────────────
console.log(`[optimize-vrm] reading ${input}`);
const { gltf, bin } = parseGlb(readFileSync(input));
const images = gltf.images || [];
const bufferViews = gltf.bufferViews || [];
const cls = classifyImages(gltf);

// which bufferViews are used by a non-image (so we must not repurpose them)
const nonImageBV = new Set();
const collectBV = (o) => {
  if (o && typeof o === "object" && "bufferView" in o && typeof o.bufferView === "number")
    nonImageBV.add(o.bufferView);
};
for (const a of gltf.accessors || []) collectBV(a);
for (const a of gltf.accessors || []) collectBV(a.sparse?.indices), collectBV(a.sparse?.values);
// meshopt / other bufferView refs would go here; VRM0 UniGLTF has none.

const tmp = mkdtempSync(join(tmpdir(), "vrmktx-"));
const newImageData = new Array(images.length).fill(null); // idx -> Buffer(ktx2) | null

let done = 0, skipped = 0;
for (let i = 0; i < images.length; i++) {
  const img = images[i];
  const mime = img.mimeType || "";
  if (img.bufferView == null || !/png|jpe?g/i.test(mime)) { skipped++; continue; }
  if (nonImageBV.has(img.bufferView)) {
    console.warn(`  ! image ${i} shares a bufferView with mesh data — skipping`);
    skipped++; continue;
  }
  const bv = bufferViews[img.bufferView];
  const start = bv.byteOffset || 0;
  const bytes = bin.subarray(start, start + bv.byteLength);
  const dim = imageSize(bytes);
  if (!dim) { console.warn(`  ! image ${i} unknown dims — skipping`); skipped++; continue; }
  const { w, h } = capDims(dim.w, dim.h, MAX);

  const ext = /png/i.test(mime) ? "png" : "jpg";
  const inFile = join(tmp, `img${i}.${ext}`);
  const outFile = join(tmp, `img${i}.ktx2`);
  writeFileSync(inFile, bytes);

  const { linear, normal } = cls[i];
  const oetf = linear ? "linear" : "srgb";
  const args = normal
    ? ["--t2", "--encode", "uastc", "--uastc_quality", "2", "--zcmp", "18",
       "--genmipmap", "--assign_oetf", oetf, "--resize", `${w}x${h}`, outFile, inFile]
    : ["--t2", "--encode", "etc1s", "--clevel", "2", "--qlevel", "128",
       "--genmipmap", "--assign_oetf", oetf, "--resize", `${w}x${h}`, outFile, inFile];

  try {
    execFileSync(TOKTX, args, { stdio: ["ignore", "ignore", "pipe"] });
    newImageData[i] = readFileSync(outFile);
    done++;
    const kind = normal ? "normal/uastc" : linear ? "linear/etc1s" : "color/etc1s";
    process.stdout.write(
      `  [${i + 1}/${images.length}] ${dim.w}x${dim.h}->${w}x${h} ${kind} ` +
      `${(bytes.length / 1e6).toFixed(1)}MB -> ${(newImageData[i].length / 1e6).toFixed(2)}MB\n`,
    );
  } catch (e) {
    console.warn(`  ! toktx failed on image ${i}: ${String(e.stderr || e).slice(0, 120)}`);
    skipped++;
  }
}

// ── rebuild buffer, preserving bufferView indices ───────────────────────────
// image bufferView -> image index (for the ones we replaced)
const bvToImage = new Map();
images.forEach((img, i) => {
  if (newImageData[i] && img.bufferView != null) bvToImage.set(img.bufferView, i);
});

const chunks = [];
let cursor = 0;
for (let b = 0; b < bufferViews.length; b++) {
  const bv = bufferViews[b];
  let data;
  if (bvToImage.has(b)) {
    data = newImageData[bvToImage.get(b)];
  } else {
    const s = bv.byteOffset || 0;
    data = bin.subarray(s, s + bv.byteLength);
  }
  const pad = align4(cursor) - cursor;
  if (pad) { chunks.push(Buffer.alloc(pad, 0)); cursor += pad; }
  bv.byteOffset = cursor;
  bv.byteLength = data.length;
  chunks.push(data);
  cursor += data.length;
}
const newBin = Buffer.concat(chunks);
if (gltf.buffers?.[0]) gltf.buffers[0].byteLength = newBin.length;

// ── patch images + textures + extensionsUsed ────────────────────────────────
images.forEach((img, i) => {
  if (newImageData[i]) img.mimeType = "image/ktx2";
});
for (const tex of gltf.textures || []) {
  if (tex.source != null && newImageData[tex.source]) {
    tex.extensions = tex.extensions || {};
    tex.extensions.KHR_texture_basisu = { source: tex.source };
  }
}
if (done > 0) {
  gltf.extensionsUsed = Array.from(new Set([...(gltf.extensionsUsed || []), "KHR_texture_basisu"]));
}

writeFileSync(output, buildGlb(gltf, newBin));
rmSync(tmp, { recursive: true, force: true });

const inMB = (readFileSync(input).length / 1e6).toFixed(1);
const outMB = (readFileSync(output).length / 1e6).toFixed(1);
console.log(`\n[optimize-vrm] ${done} textures encoded, ${skipped} skipped`);
console.log(`[optimize-vrm] ${inMB}MB -> ${outMB}MB  =>  ${output}`);
