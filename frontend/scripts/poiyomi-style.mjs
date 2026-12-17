// Poiyomi shader properties -> BawtHub Style layers, for vrchat-controls.mjs.
//
// Many avatar menu entries change nothing but Poiyomi material properties
// (a hair colour that fades in a decal texture, say). The VRM has none of
// that, but the viewer's Style layers (extras.bawthubStyle, styleLayers.ts)
// can composite a texture over a material's base with a live amount. This
// maps the Poiyomi properties that fit that model onto Style layers driven
// by a Style control, and the menu's effect tables then set that control
// ({ kind: "style" } actions). Anything it can't express keeps a reason.
//
// Supported today: a full-UV decal slot (`_DecalBlendAlpha[N]`, blend
// Replace or Multiply, any colour, no placement/rotation/tiling) whose texture is in the
// indexed assets. The decal texture is embedded in the output VRM.
//
// Materials are read from the Unity `.mat` files under the asset dirs,
// matched to glTF materials by name with spaces dropped (as Poiyomi does for
// its renamed animated properties, `_Prop_<MaterialName>`).

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { parseUnityFile } from "./vrchat-controls.mjs";

const squash = (s) => s.replace(/\s+/g, "");

/** The source material of a "<material> UV tile r_c" piece split out by
 *  bake-vrm-morphs.mjs; any other name is its own source. */
export const tileSource = (name) => /^(.*) UV tile \d+_\d+$/.exec(name)?.[1] ?? name;

function propList(list) {
  const out = new Map();
  for (const e of list ?? []) for (const [k, v] of Object.entries(e)) out.set(k, v);
  return out;
}

/** Every Poiyomi-style `.mat` under the dirs, keyed by squashed name. */
export function readPoiMaterials(dirs) {
  const out = new Map();
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (name.endsWith(".mat")) {
        const doc = [...parseUnityFile(readFileSync(p, "utf8")).values()].find((x) => x.type === "Material");
        const sp = doc?.data?.m_SavedProperties;
        if (!sp) continue;
        const key = squash(doc.data.m_Name ?? path.basename(name, ".mat"));
        if (out.has(key)) { out.get(key).ambiguous = true; continue; }
        out.set(key, { name: doc.data.m_Name, file: p, tex: propList(sp.m_TexEnvs), floats: propList(sp.m_Floats), colors: propList(sp.m_Colors) });
      }
    }
  };
  for (const d of dirs) walk(d);
  return out;
}

const DECAL = /^_DecalBlendAlpha(\d?)$/;
const near = (a, b) => Math.abs(a - b) < 1e-3;
// Mirrors the viewer (styleLayers.ts): textured layers each take a sampler and
// keep the tight cap; colour-only layers count toward the larger total.
const MAX_TEXTURE_LAYERS = 6;
const MAX_LAYERS = 8;
const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };

/** Piecewise-linear lookup over sorted [at, value] points, flat past the ends. */
function lookup(points, v) {
  if (v <= points[0][0]) return points[0][1];
  for (let k = 1; k < points.length; k++) {
    const [a, va] = points[k - 1], [b, vb] = points[k];
    if (v <= b) return b === a ? vb : va + ((v - a) / (b - a)) * (vb - va);
  }
  return points[points.length - 1][1];
}

export class PoiStyle {
  /** json: the VRM's glTF JSON (mutated by finish); vrm: vrmIndex(json).
   *  bindings: map.json `style`, menu parameters whose look the model's
   *  existing Style controls already draw (see bindParams). */
  constructor({ json, vrm, byGuid, materials, bindings = {} }) {
    this.json = json;
    this.vrm = vrm;
    this.byGuid = byGuid;
    this.materials = materials;
    this.layers = new Map(); // control id -> { material, slot, file, mode, default }
    this.bindings = new Map(); // param -> { controls: [[id, points, choices]], note }
    this.bindProblems = new Map(); // param -> reason the binding can't be used
    this.covered = new Set(); // `${unityPath}|${attr}` a binding stands in for
    const existing = new Map((json.extras?.bawthubStyle?.controls ?? []).map((c) => [c.id, c]));
    for (const [param, spec] of Object.entries(bindings ?? {})) {
      const controls = [];
      for (const [id, pts] of Object.entries(spec ?? {})) {
        if (id.startsWith("@")) continue;
        const c = existing.get(id);
        if (!c) { this.bindProblems.set(param, `Style binding for ${param}: the VRM has no Style control ${id}`); break; }
        const points = Array.isArray(pts) ? pts.filter((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)).sort((a, b) => a[0] - b[0]) : [];
        if (!points.length) { this.bindProblems.set(param, `Style binding for ${param}: ${id} has no [value, amount] points`); break; }
        controls.push([id, points, c.options?.length ?? 0]);
      }
      if (this.bindProblems.has(param)) continue;
      const keep = new Set((spec["@keep"] ?? []).map(String));
      this.bindings.set(param, { controls, keep, note: typeof spec["@note"] === "string" ? spec["@note"] : null });
    }
  }

  /** Bound parameters: the Poiyomi properties each one animates are drawn by
   *  the model's own Style controls (authored by hand, say), so they resolve
   *  to those controls' values instead of new layers or "not in the VRM"
   *  reasons. `@keep` lists base property names still resolved normally.
   *  fx: FxController; defaults: parameter defaults. */
  bindParams(fx, defaults) {
    const base = fx.evaluate(defaults).props;
    for (const [param, b] of this.bindings) {
      const values = new Set([0, 1, defaults.get(param) ?? 0]);
      for (const [, pts] of b.controls) for (const [at] of pts) values.add(at);
      for (const v of values) {
        const vals = new Map(defaults);
        vals.set(param, v);
        const props = fx.evaluate(vals).props;
        for (const k of new Set([...props.keys(), ...base.keys()])) {
          if (k.startsWith("pptr:")) continue;
          const a = props.get(k), c = base.get(k);
          if (a !== undefined && c !== undefined && Math.abs(a - c) < 1e-4) continue;
          const [unityPath, attr] = JSON.parse(k);
          if (!attr.startsWith("material.")) continue;
          // Kept names match with or without Poiyomi's `_<MaterialName>` suffix.
          const raw = attr.slice(9);
          if ([...b.keep].some((p) => raw === p || raw.startsWith(`${p}_`))) continue;
          this.covered.add(`${unityPath || "(root)"}|${attr}`);
        }
      }
    }
  }

  /** Style actions a bound parameter's value sets. */
  bindingActions(param, value) {
    const b = this.bindings.get(param);
    if (!b) return [];
    return b.controls.map(([control, pts, choices]) => {
      const v = lookup(pts, value);
      return { kind: "style", control, value: choices ? Math.min(choices - 1, Math.max(0, Math.round(v))) : Math.min(1, Math.max(0, v)) };
    });
  }

  /** Parameter values a binding's points name, sampled into its effects table. */
  bindingPoints(param) {
    return [...new Set((this.bindings.get(param)?.controls ?? []).flatMap(([, pts]) => pts.map(([at]) => at)))];
  }

  /** Reasons a parameter's binding adds (its note, or why it couldn't bind). */
  bindingReasons(param) {
    if (this.bindProblems.has(param)) return [this.bindProblems.get(param)];
    const n = this.bindings.get(param)?.note;
    return n ? [n] : [];
  }

  /** Style layers a material would carry, authored plus new ones: total and
   *  textured. Every new layer here is a textured decal. */
  layerCount(material) {
    const authored = this.json.extras?.bawthubStyle?.materials?.[material]?.layers ?? [];
    let total = authored.length;
    let textured = authored.filter((l) => l.texture !== undefined).length;
    for (const l of this.layers.values()) if (l.material === material && l.kind !== "alphaAdd") { total++; textured++; }
    return { total, textured };
  }

  /** Why one more textured layer doesn't fit on the material, or null. */
  layerFull(material, total, textured) {
    if (textured >= MAX_TEXTURE_LAYERS) return `${material} already has ${MAX_TEXTURE_LAYERS} textured Style layers`;
    if (total >= MAX_LAYERS) return `${material} already has ${MAX_LAYERS} Style layers`;
    return null;
  }

  /** The glTF material a renamed or plain property targets on a node. */
  pickMaterial(nodeName, prop) {
    // Split UV-tile pieces answer to their source material: the bake may have
    // moved every face of it into pieces, leaving no slot with its own name.
    const mats = [...new Set((this.vrm.get(nodeName)?.materials ?? []).map(tileSource))];
    for (const m of mats) {
      const suffix = `_${squash(m)}`;
      if (prop.endsWith(suffix)) return { gltf: m, prop: prop.slice(0, -suffix.length) };
    }
    return mats.length === 1 ? { gltf: mats[0], prop } : { prop };
  }

  /** One animated `material.*` property -> a Style action, or a reason. */
  resolve(where, nodeName, attr, value) {
    const raw = attr.slice(9);
    if (!nodeName) return { unsupported: `shader property ${raw} on ${where}: no such node in the VRM` };
    if (!this.vrm.get(nodeName)?.materials.length) return { unsupported: `shader property ${raw} on ${where}: node has no mesh in the VRM` };
    if (this.covered.has(`${where}|${attr}`)) return { ignore: true };
    const { gltf, prop } = this.pickMaterial(nodeName, raw);
    if (prop === "_AlphaMod" && gltf) return this.alphaMod(where, raw, gltf, value);
    const decal = DECAL.exec(prop);
    if (!decal) return { unsupported: `shader property ${raw} on ${where}: Poiyomi material animation, not in the VRM` };
    if (!gltf) return { unsupported: `shader property ${raw} on ${where}: can't tell which of the node's materials it targets` };
    const slot = decal[1] || "";
    const why = (s) => ({ unsupported: `decal ${slot || 0} on ${gltf}: ${s}` });
    const mat = this.materials.get(squash(gltf));
    if (!mat) return why("no Unity material file for it in the assets");
    if (mat.ambiguous) return why("several Unity material files share its name");
    // A disabled slot draws nothing in VRChat either, so animating it is a no-op.
    if (mat.floats.get(`_DecalEnabled${slot}`) === 0) return { ignore: true };
    const blend = mat.floats.get(`_DecalBlendType${slot}`) ?? 0;
    const mode = blend === 0 ? "mix" : blend === 2 ? "multiply" : null;
    if (!mode) return why(`blend type ${blend} has no Style equivalent`);
    const pos = mat.colors.get(`_DecalPosition${slot}`) ?? { r: 0.5, g: 0.5 };
    const scale = mat.colors.get(`_DecalScale${slot}`) ?? { r: 1, g: 1 };
    if (!near(pos.r, 0.5) || !near(pos.g, 0.5) || !near(scale.r, 1) || !near(scale.g, 1)
      || !near(mat.floats.get(`_DecalRotation${slot}`) ?? 0, 0) || (mat.floats.get(`_DecalTiled${slot}`) ?? 0) !== 0) {
      return why("placed decal (position, scale, rotation or tiling), only full-UV decals map to Style");
    }
    const color = mat.colors.get(`_DecalColor${slot}`) ?? { r: 1, g: 1, b: 1 };
    // Poiyomi multiplies the decal by its colour in sRGB space, as the Style
    // shader composites; white needs no gain.
    const gain = near(color.r, 1) && near(color.g, 1) && near(color.b, 1) ? undefined : [color.r, color.g, color.b].map((c) => Math.max(0, c));
    const guid = mat.tex.get(`_DecalTexture${slot}`)?.m_Texture?.guid;
    const file = guid ? this.byGuid.get(guid) : undefined;
    if (!file) return why(guid ? "decal texture not in the indexed assets" : "decal slot has no texture");
    if (!MIME[path.extname(file).toLowerCase()]) return why(`decal texture ${path.basename(file)} is not PNG or JPEG`);
    const id = `poi-${squash(gltf).toLowerCase()}-decal${slot || 0}`;
    if (!this.layers.has(id)) {
      // The viewer refuses a material with more layers than it can composite,
      // so a decal past the limit stays unsupported rather than half-written.
      const { total, textured } = this.layerCount(gltf);
      const full = this.layerFull(gltf, total, textured);
      if (full) return why(full);
      this.layers.set(id, { material: gltf, slot: Number(slot || 0), file, mode, gain, default: Math.min(1, Math.max(0, mat.floats.get(`_DecalBlendAlpha${slot}`) ?? 0)) });
    }
    return { action: { kind: "style", control: id, value: Math.min(1, Math.max(0, value)) } };
  }

  /** `_AlphaMod` adds to the material's alpha. It maps to a Style alphaAdd
   *  driven by a slider holding the added amount; only a material the VRM
   *  already blends can show it, and only non-negative amounts fit. */
  alphaMod(where, raw, gltf, value) {
    const why = (s) => ({ unsupported: `shader property ${raw} on ${where}: ${s}` });
    const gm = this.json.materials.find((x) => x.name === gltf);
    if (gm?.alphaMode !== "BLEND") return why(`alpha mod needs a blended material, ${gltf} is ${gm?.alphaMode ?? "OPAQUE"} in the VRM`);
    if (value < 0) return why("negative alpha mod has no Style equivalent");
    const mat = this.materials.get(squash(gltf));
    const id = `poi-${squash(gltf).toLowerCase()}-alphamod`;
    if (!this.layers.has(id)) {
      const def = mat && !mat.ambiguous ? mat.floats.get("_AlphaMod") ?? 0 : 0;
      this.layers.set(id, { kind: "alphaAdd", material: gltf, slot: -1, default: Math.min(1, Math.max(0, def)) });
    }
    return { action: { kind: "style", control: id, value: Math.min(1, value) } };
  }

  /** Embed the decal textures and write the Style block. `bin` is the GLB's
   *  BIN chunk payload; returns the new payload. Only layers a kept control
   *  uses are written. */
  finish(bin, used) {
    const json = this.json;
    const layers = [...this.layers].filter(([id]) => used.has(id)).sort((a, b) => a[1].material.localeCompare(b[1].material) || a[1].slot - b[1].slot);
    if (!layers.length) return { bin, dropped: [] };
    const style = json.extras?.bawthubStyle ?? { version: 1, controls: [], materials: {} };
    const parts = [bin];
    let len = bin.length;
    const texOf = new Map();
    const dropped = [];
    for (const [id, l] of layers) {
      const m = (style.materials[l.material] ??= {});
      if (l.kind === "alphaAdd") {
        m.alphaAdd = [{ control: id }];
        if (!style.controls.some((c) => c.id === id)) style.controls.push({ id, label: `${l.material} opacity`, kind: "slider", default: l.default });
        continue;
      }
      const full = this.layerFull(l.material, m.layers?.length ?? 0, (m.layers ?? []).filter((x) => x.texture !== undefined).length);
      if (full) { dropped.push(`${id}: ${full}`); continue; }
      let mi = json.materials.findIndex((x) => x.name === l.material);
      if (mi < 0) mi = json.materials.findIndex((x) => tileSource(x.name ?? "") === l.material);
      const baseTex = json.materials[mi]?.pbrMetallicRoughness?.baseColorTexture?.index;
      if (baseTex === undefined) { dropped.push(`${id}: ${l.material} has no base colour texture to layer over`); continue; }
      if (!texOf.has(l.file)) {
        const data = readFileSync(l.file);
        const pad = (4 - (len % 4)) % 4;
        if (pad) { parts.push(Buffer.alloc(pad)); len += pad; }
        (json.bufferViews ??= []).push({ buffer: 0, byteOffset: len, byteLength: data.length });
        parts.push(data);
        len += data.length;
        (json.images ??= []).push({ name: path.basename(l.file, path.extname(l.file)), bufferView: json.bufferViews.length - 1, mimeType: MIME[path.extname(l.file).toLowerCase()] });
        const sampler = json.textures[baseTex]?.sampler;
        json.textures.push({ source: json.images.length - 1, ...(sampler !== undefined ? { sampler } : {}) });
        texOf.set(l.file, json.textures.length - 1);
      }
      (m.layers ??= []).push({ mode: l.mode, texture: texOf.get(l.file), ...(l.gain ? { gain: l.gain } : {}), amount: [{ control: id }] });
      if (!style.controls.some((c) => c.id === id)) {
        style.controls.push({ id, label: `${l.material} decal ${l.slot}`, kind: "slider", default: l.default });
      }
    }
    const pad = (4 - (len % 4)) % 4;
    if (pad) parts.push(Buffer.alloc(pad));
    const out = Buffer.concat(parts);
    json.buffers[0].byteLength = out.length;
    json.extras = { ...(json.extras ?? {}), bawthubStyle: style };
    return { bin: out, dropped };
  }
}
