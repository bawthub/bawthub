// Unity particle systems on a VRChat avatar -> BawtHub viewer emitters.
//
// Reads the avatar prefab (and the prefabs it instantiates) as YAML text,
// finds every ParticleSystem, matches it to the VRM node exported for its
// GameObject, and describes it as a small emitter spec the viewer simulates
// (frontend/src/app/avatar/particles). The spec covers the modules hand
// effects use: start lifetime/speed/size/rotation/colour, gravity, emission
// rate (time and distance), sphere/hemisphere/cone/box/circle shapes, size,
// colour and rotation over lifetime, noise, flipbook sheets, billboard and
// stretched rendering with additive or alpha blending. Everything else a
// system uses is listed in the report, never silently dropped.
//
// Unity -> glTF: VRM 0.x exports reverse Z, VRM 1.0 reverses X. The VRM
// armature is normalised (no node rotations), so an emitter's orientation is
// its rotation inside the prefab it came from; bones above it count as
// identity.

import { readFileSync } from "node:fs";
import path from "node:path";
import { parseUnityFile } from "./vrchat-controls.mjs";

export const PARTICLES_VERSION = 1;
const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };

/** Unity wraps long flow maps over lines (`{fileID: 1, guid: x,\n  type: 3}`);
 *  join them so the YAML subset parser reads them as maps. */
function joinFlowMaps(text) {
  let prev;
  do { prev = text; text = text.replace(/(\{[^}\n]*)\r?\n\s+/g, "$1 "); } while (text !== prev);
  return text;
}

function loadUnity(file) {
  return parseUnityFile(joinFlowMaps(readFileSync(file, "utf8")));
}

const id = (r) => (r && r.fileID !== undefined && String(r.fileID) !== "0" ? String(r.fileID) : null);

/** Set `a.b.Array.data[2].c` on a parsed Unity object; false when the path
 *  doesn't exist (overrides of fields this reader ignores). */
function setPath(obj, propertyPath, value) {
  const parts = propertyPath.replace(/\.Array\.data\[(\d+)\]/g, ".$1").split(".");
  let o = obj;
  for (let k = 0; k < parts.length - 1; k++) {
    if (o == null || typeof o !== "object" || !(parts[k] in o)) return false;
    o = o[parts[k]];
  }
  const last = parts[parts.length - 1];
  if (o == null || typeof o !== "object" || !(last in o)) return false;
  const n = Number(value);
  o[last] = typeof value === "string" && value !== "" && Number.isFinite(n) ? n : value;
  return true;
}

// ─── Prefab hierarchy ───────────────────────────────────────────────────────

/**
 * Every ParticleSystem reachable from a prefab file, through nested prefab
 * instances. Each result: { names: GameObject names from the top of what this
 * file knows down to the system, active: authored activeSelf per name,
 * rotations: local Unity quaternions per name, ps, renderer, notes }.
 */
export function readPrefabParticles(file, byGuid, overrides = new Map(), depth = 0) {
  const docs = loadUnity(file);
  const notes = [];
  // Apply the instancing prefab's overrides to this file's objects.
  for (const [fid, list] of overrides) {
    const d = docs.get(fid);
    if (!d) continue;
    for (const m of list) if (!setPath(d.data, m.propertyPath, m.value)) {
      if (d.classId === 198 || d.classId === 199) notes.push(`override ${m.propertyPath} on ${d.type} not applied`);
    }
  }
  const goOf = new Map(); // transform id -> GameObject data
  const tfOfGo = new Map();
  for (const [fid, d] of docs) if (d.classId === 4 || d.classId === 224) {
    const g = id(d.data.m_GameObject);
    if (g && docs.get(g)) { goOf.set(fid, docs.get(g).data); tfOfGo.set(g, fid); }
  }
  // Nested instances: their root transform's parent lives in this file.
  const out = [];
  const instanceRoots = new Map(); // parent transform id -> [results from nested]
  for (const [fid, d] of docs) {
    if (d.classId !== 1001) continue;
    const src = byGuid.get(d.data.m_SourcePrefab?.guid);
    if (!src || !src.endsWith(".prefab")) continue;
    if (depth > 6) { notes.push(`nested prefab ${path.basename(src)} too deep`); continue; }
    const mods = new Map();
    for (const m of d.data.m_Modification?.m_Modifications ?? []) {
      const t = id(m.target);
      if (!t || typeof m.propertyPath !== "string") continue;
      if (!mods.has(t)) mods.set(t, []);
      mods.get(t).push({ propertyPath: m.propertyPath, value: m.value });
    }
    const nested = readPrefabParticles(src, byGuid, mods, depth + 1);
    notes.push(...nested.notes);
    const parent = id(d.data.m_Modification?.m_TransformParent);
    for (const r of nested.systems) {
      if (!instanceRoots.has(parent)) instanceRoots.set(parent, []);
      instanceRoots.get(parent).push(r);
    }
    void fid;
  }
  // Chain from a transform up through this file's transforms.
  const chain = (tf) => {
    const names = [], active = [], rotations = [];
    for (let t = tf, n = 0; t && n < 256; n++) {
      const d = docs.get(t);
      const go = goOf.get(t);
      if (!d || !go) break; // stripped transform from another asset: unknown above here
      names.unshift(String(go.m_Name ?? ""));
      active.unshift(Number(go.m_IsActive ?? 1) !== 0);
      const q = d.data.m_LocalRotation ?? { x: 0, y: 0, z: 0, w: 1 };
      rotations.unshift([Number(q.x), Number(q.y), Number(q.z), Number(q.w)]);
      t = id(d.data.m_Father);
    }
    return { names, active, rotations };
  };
  for (const [fid, d] of docs) {
    if (d.classId !== 198) continue;
    const g = id(d.data.m_GameObject);
    const tf = g ? tfOfGo.get(g) : undefined;
    if (!tf) continue;
    const renderer = [...docs.values()].find((x) => x.classId === 199 && id(x.data.m_GameObject) === g)?.data ?? null;
    out.push({ ...chain(tf), ps: d.data, renderer, fileId: fid, file });
  }
  for (const [parent, list] of instanceRoots) {
    const up = parent && docs.get(parent) && goOf.get(parent) ? chain(parent) : { names: [], active: [], rotations: [] };
    for (const r of list) out.push({ ...r, names: [...up.names, ...r.names], active: [...up.active, ...r.active], rotations: [...up.rotations, ...r.rotations] });
  }
  return { systems: out, notes };
}

// ─── Curves and gradients ───────────────────────────────────────────────────

/** [min, max] start value of a MinMaxCurve. */
function range(c, notes, what) {
  if (!c) return [0, 0];
  const s = Number(c.scalar ?? 0);
  if (c.minMaxState === 3) return [Number(c.minScalar ?? 0), s];
  if (c.minMaxState === 1 || c.minMaxState === 2) {
    notes.add(`${what}: curve over the system's duration, its start value used`);
    const k0 = Number(c.maxCurve?.m_Curve?.[0]?.value ?? 1) * s;
    const k1 = c.minMaxState === 2 ? Number(c.minCurve?.m_Curve?.[0]?.value ?? 1) * s : k0;
    return [Math.min(k0, k1), Math.max(k0, k1)];
  }
  return [s, s];
}

/** Curve over normalised life as [[t, v], ...] (linear between keys). */
function curve(c, notes, what) {
  if (!c) return null;
  const s = Number(c.scalar ?? 1);
  if (c.minMaxState === 0) return [[0, s], [1, s]];
  if (c.minMaxState === 3) { notes.add(`${what}: random between constants, mean used`); const m = (Number(c.minScalar ?? 0) + s) / 2; return [[0, m], [1, m]]; }
  const keys = (c.maxCurve?.m_Curve ?? []).map((k) => [Number(k.time), Number(k.value) * s]);
  if (c.minMaxState === 2) notes.add(`${what}: random between two curves, upper curve used`);
  return keys.length ? keys : null;
}

function rgba(c) {
  return [Number(c?.r ?? 1), Number(c?.g ?? 1), Number(c?.b ?? 1), Number(c?.a ?? 1)];
}

function gradientKeys(g) {
  if (!g) return null;
  const nc = Number(g.m_NumColorKeys ?? 2), na = Number(g.m_NumAlphaKeys ?? 2);
  const color = [], alpha = [];
  for (let k = 0; k < nc; k++) { const c = g[`key${k}`]; color.push([Number(g[`ctime${k}`] ?? 0) / 65535, Number(c?.r ?? 1), Number(c?.g ?? 1), Number(c?.b ?? 1)]); }
  for (let k = 0; k < na; k++) alpha.push([Number(g[`atime${k}`] ?? 0) / 65535, Number(g[`key${k}`]?.a ?? 1)]);
  return { color, alpha };
}

function startColor(g, notes) {
  // One colour: Unity uses maxColor only (no min), so recolour clips that
  // set maxColor recolour every particle.
  if (!g || g.minMaxState === 0) return { max: rgba(g?.maxColor) };
  if (g.minMaxState === 2) return { min: rgba(g.minColor), max: rgba(g.maxColor) };
  notes.add("start colour: gradient sampling approximated by its end colours");
  const k = gradientKeys(g.maxGradient);
  const first = k ? [...k.color[0].slice(1), k.alpha[0][1]] : [1, 1, 1, 1];
  const last = k ? [...k.color[k.color.length - 1].slice(1), k.alpha[k.alpha.length - 1][1]] : [1, 1, 1, 1];
  return { min: first, max: last };
}

// ─── Unity -> glTF transforms ───────────────────────────────────────────────

const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/** Unity Euler degrees (applied Z, X, Y) -> quaternion. */
function euler(e) {
  const r = (d) => (Number(d ?? 0) * Math.PI) / 360;
  const qx = [Math.sin(r(e?.x)), 0, 0, Math.cos(r(e?.x))];
  const qy = [0, Math.sin(r(e?.y)), 0, Math.cos(r(e?.y))];
  const qz = [0, 0, Math.sin(r(e?.z)), Math.cos(r(e?.z))];
  return qmul(qmul(qy, qx), qz);
}

/** Column-major 4x4 from rotation, translation, scale. */
function trs(q, t, s) {
  const [x, y, z, w] = q;
  const m = [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    t[0], t[1], t[2], 1,
  ];
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] *= s[c];
  return m;
}

function mmul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}

/** Matrix taking a point in the shape's canonical Unity space to the glTF
 *  node's local space: (Unity -> glTF flip) * emitter rotation * shape TRS. */
export function shapeMatrix(rotations, shape, vrm1) {
  let q = [0, 0, 0, 1];
  // Every rotation the prefab data knows (bones above it are unknown and
  // count as identity, as the normalised VRM armature is).
  for (const r of rotations) q = qmul(q, r);
  const sp = shape?.m_Position ?? {}, ss = shape?.m_Scale ?? {};
  const local = trs(euler(shape?.m_Rotation), [Number(sp.x ?? 0), Number(sp.y ?? 0), Number(sp.z ?? 0)], [Number(ss.x ?? 1), Number(ss.y ?? 1), Number(ss.z ?? 1)]);
  const flip = vrm1 ? [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1];
  return mmul(flip, mmul(trs(q, [0, 0, 0], [1, 1, 1]), local)).map((v) => Math.round(v * 1e6) / 1e6);
}

// ─── Emitter spec ───────────────────────────────────────────────────────────

const SHAPES = { 0: "sphere", 1: "sphere", 2: "hemisphere", 3: "hemisphere", 4: "cone", 5: "box", 7: "cone", 8: "cone", 10: "circle", 11: "circle", 15: "box", 16: "box" };
const RENDER = { 0: "billboard", 1: "stretch", 2: "billboard", 3: "billboard" };

function readMaterial(guid, byGuid) {
  const file = guid ? byGuid.get(guid) : undefined;
  if (!file) return null;
  const doc = [...loadUnity(file).values()].find((d) => d.classId === 21)?.data;
  if (!doc) return null;
  const list = (l) => { const m = new Map(); for (const e of l ?? []) for (const [k, v] of Object.entries(e)) m.set(k, v); return m; };
  const sp = doc.m_SavedProperties ?? {};
  return { name: doc.m_Name, tex: list(sp.m_TexEnvs), floats: list(sp.m_Floats), colors: list(sp.m_Colors) };
}

/** Emitter spec (without node/id) plus the reasons for anything left out. */
export function emitterSpec(sys, byGuid, vrm1) {
  const notes = new Set();
  const p = sys.ps, I = p.InitialModule ?? {};
  const on = (m) => m && Number(m.enabled ?? 0) === 1;
  const spec = {
    duration: Number(p.lengthInSec ?? 5),
    looping: Number(p.looping ?? 1) === 1,
    delay: range(p.startDelay, notes, "start delay")[0],
    prewarm: Number(p.prewarm ?? 0) === 1,
    world: Number(p.moveWithTransform ?? 0) === 1,
    lifetime: range(I.startLifetime, notes, "start lifetime"),
    speed: range(I.startSpeed, notes, "start speed"),
    size: range(I.startSize, notes, "start size"),
    rotation: range(I.startRotation, notes, "start rotation"),
    gravity: range(I.gravityModifier, notes, "gravity"),
    startColor: startColor(I.startColor, notes),
    maxParticles: Math.min(2000, Number(I.maxNumParticles ?? 1000)),
    rate: 0,
    rateOverDistance: 0,
  };
  if (Number(I.size3D ?? 0) === 1) notes.add("3D start size: X size used");
  if (Number(p.moveWithTransform ?? 0) === 2) notes.add("custom simulation space: world used");
  const E = p.EmissionModule;
  if (on(E)) {
    spec.rate = range(E.rateOverTime, notes, "emission rate")[1];
    spec.rateOverDistance = range(E.rateOverDistance, notes, "emission over distance")[1];
    if (Number(E.m_BurstCount ?? 0) > 0) notes.add("emission bursts not rendered");
  }
  const S = p.ShapeModule;
  if (on(S)) {
    const type = SHAPES[S.type];
    if (!type) notes.add(`shape type ${S.type}: emitted from a point`);
    spec.shape = {
      type: type ?? "point",
      radius: Number(S.radius?.value ?? S.radius ?? 0),
      radiusThickness: Number(S.radiusThickness ?? 1),
      angle: Number(S.angle ?? 0),
      arc: Number(S.arc?.value ?? 360),
      box: [Number(S.m_Scale?.x ?? 1), Number(S.m_Scale?.y ?? 1), Number(S.m_Scale?.z ?? 1)],
      matrix: shapeMatrix(sys.rotations, S, vrm1),
    };
    if (Number(S.randomDirectionAmount ?? 0) > 0 || Number(S.sphericalDirectionAmount ?? 0) > 0) notes.add("shape direction randomisation not rendered");
  } else {
    spec.shape = { type: "point", radius: 0, radiusThickness: 1, angle: 0, arc: 360, box: [1, 1, 1], matrix: shapeMatrix(sys.rotations, null, vrm1) };
  }
  if (on(p.SizeModule)) spec.sizeOverLife = curve(p.SizeModule.curve, notes, "size over lifetime");
  if (on(p.ColorModule)) {
    const g = p.ColorModule.gradient;
    if (g?.minMaxState === 1 || g?.minMaxState === 3) spec.colorOverLife = gradientKeys(g.maxGradient);
    else spec.colorOverLife = { color: [[0, ...rgba(g?.maxColor).slice(0, 3)]], alpha: [[0, rgba(g?.maxColor)[3]]] };
    if (g?.minMaxState === 3) notes.add("colour over lifetime: random between gradients, one used");
  }
  if (on(p.RotationModule)) spec.spin = range(p.RotationModule.curve, notes, "rotation over lifetime");
  if (on(p.NoiseModule)) {
    spec.noise = { strength: range(p.NoiseModule.strength, notes, "noise strength")[1], frequency: Number(p.NoiseModule.frequency ?? 0.5), scroll: range(p.NoiseModule.scrollSpeed, notes, "noise scroll")[1] };
  }
  if (on(p.UVModule)) {
    const U = p.UVModule;
    if (Number(U.mode ?? 0) !== 0) notes.add("sprite-mode texture sheet not rendered");
    if (Number(U.animationType ?? 0) !== 0) notes.add("single-row texture sheet: whole sheet used");
    spec.sheet = {
      tilesX: Math.max(1, Number(U.tilesX ?? 1)), tilesY: Math.max(1, Number(U.tilesY ?? 1)),
      frames: curve(U.frameOverTime, notes, "sheet frame") ?? [[0, 0], [1, 1]],
      startFrame: range(U.startFrame, notes, "sheet start frame")[0],
      cycles: Number(U.cycles ?? 1),
    };
  }
  for (const [mod, what] of [["VelocityModule", "velocity over lifetime"], ["ForceModule", "force over lifetime"], ["ClampVelocityModule", "limit velocity"], ["InheritVelocityModule", "inherit velocity"], ["ExternalForcesModule", "external forces"], ["CollisionModule", "collision"], ["TriggerModule", "triggers"], ["SubModule", "sub-emitters"], ["LightsModule", "particle lights"], ["TrailModule", "trails"], ["ColorBySpeedModule", "colour by speed"], ["SizeBySpeedModule", "size by speed"], ["RotationBySpeedModule", "rotation by speed"], ["CustomDataModule", "custom data"]]) {
    if (on(p[mod])) notes.add(`${what} not rendered`);
  }
  // Renderer and its material.
  const r = sys.renderer;
  const render = { mode: "billboard", blend: "additive", tint: [1, 1, 1, 1], texture: null, lengthScale: 1, velocityScale: 0 };
  if (!r || Number(r.m_Enabled ?? 1) === 0) {
    spec.hidden = true;
    notes.add("no enabled particle renderer: nothing drawn");
  } else {
    const mode = RENDER[r.m_RenderMode];
    if (!mode) notes.add(`render mode ${r.m_RenderMode === 4 ? "mesh" : r.m_RenderMode}: drawn as billboards`);
    if (r.m_RenderMode === 2 || r.m_RenderMode === 3) notes.add("horizontal/vertical billboards: camera-facing used");
    render.mode = mode ?? "billboard";
    render.lengthScale = Number(r.m_LengthScale ?? 1);
    render.velocityScale = Number(r.m_VelocityScale ?? 0);
    const mat = readMaterial(r.m_Materials?.[0]?.guid, byGuid);
    if (!mat) notes.add("particle material not in the indexed assets: plain soft dots used");
    else {
      const src = Number(mat.floats.get("_SrcBlend") ?? 5), dst = Number(mat.floats.get("_DstBlend") ?? 10);
      render.blend = dst === 1 ? "additive" : "alpha";
      if (dst !== 1 && dst !== 10) notes.add(`blend ${src}/${dst}: alpha blending used`);
      render.tint = rgba(mat.colors.get("_Color") ?? mat.colors.get("_TintColor") ?? { r: 1, g: 1, b: 1, a: 1 });
      // Legacy Particles/* shaders double _TintColor.
      if (!mat.colors.has("_Color") && mat.colors.has("_TintColor")) render.tint = render.tint.map((v, i) => (i < 3 ? v * 2 : v));
      const tg = mat.tex.get("_MainTex")?.m_Texture?.guid;
      const tfile = tg ? byGuid.get(tg) : undefined;
      if (tfile && MIME[path.extname(tfile).toLowerCase()]) render.textureFile = tfile;
      else if (tg && !/^0+f0+$/.test(tg)) notes.add("particle texture not PNG/JPEG or not indexed: plain soft dots used");
    }
  }
  spec.render = render;
  return { spec, notes: [...notes].sort() };
}

// ─── Matching to the VRM ────────────────────────────────────────────────────

/** Name chain (root first) for every glTF node. */
export function nodeChains(json) {
  const parent = new Map();
  (json.nodes ?? []).forEach((n, i) => (n.children ?? []).forEach((c) => parent.set(c, i)));
  return (json.nodes ?? []).map((_, i) => {
    const names = [];
    for (let j = i, n = 0; j !== undefined && n < 512; j = parent.get(j), n++) names.unshift(String(json.nodes[j]?.name ?? ""));
    return names;
  });
}

const endsWith = (chain, tail) => tail.length <= chain.length && tail.every((n, k) => chain[chain.length - tail.length + k] === n);

/** The one node whose name chain ends with `names` (longest unique suffix
 *  wins); null when none or several match. */
export function matchNode(chains, names) {
  for (let len = names.length; len >= 1; len--) {
    const tail = names.slice(names.length - len);
    const hits = [];
    chains.forEach((c, i) => { if (endsWith(c, tail)) hits.push(i); });
    if (hits.length === 1) return { node: hits[0], depth: len };
    if (hits.length > 1 && len === names.length) return null;
  }
  return null;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "emitter";

/**
 * Build the particles block for a VRM. Returns { emitters, byNode, report }
 * where emitters still hold `textureFile` (embedded by `finishParticles`).
 */
export function importParticles({ prefab, byGuid, json }) {
  const vrm1 = !!json.extensions?.VRMC_vrm;
  const chains = nodeChains(json);
  const { systems, notes } = readPrefabParticles(prefab, byGuid);
  const emitters = [];
  const report = { systems: [], notes: [...new Set(notes)].sort() };
  const ids = new Set();
  for (const sys of systems) {
    const where = sys.names.join("/");
    const hit = matchNode(chains, sys.names);
    if (!hit) { report.systems.push({ path: where, status: "unsupported", reasons: ["no unique VRM node for this GameObject"] }); continue; }
    const { spec, notes: why } = emitterSpec(sys, byGuid, vrm1);
    // Gates: the matched VRM nodes from the system up, with the authored
    // active state of each GameObject (an inactive parent hides the system).
    const gates = [];
    const parentOf = new Map();
    json.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parentOf.set(c, i)));
    for (let k = 0, node = hit.node; k < hit.depth && node !== undefined; k++, node = parentOf.get(node)) {
      gates.push({ node, active: sys.active[sys.active.length - 1 - k] });
    }
    // Inactive GameObjects above the matched chain still hide it.
    const aboveInactive = sys.active.slice(0, sys.active.length - hit.depth).some((a) => !a);
    if (aboveInactive) gates.push({ node: gates[gates.length - 1].node, active: false });
    let eid = slug(sys.names.slice(-2).join(" "));
    for (let n = 2; ids.has(eid); n++) eid = `${slug(sys.names.slice(-2).join(" "))}-${n}`;
    ids.add(eid);
    emitters.push({ id: eid, node: hit.node, gates, ...spec });
    report.systems.push({ path: where, id: eid, node: json.nodes[hit.node].name, status: why.length ? "partial" : "supported", reasons: why });
  }
  const byNode = new Map(emitters.map((e) => [e.node, e]));
  return { emitters, byNode, report, chains };
}

/** Clip property on a particle system -> action, or null when not a particle property. */
export function resolveParticleProp(particles, unityPath, attr, classId, value) {
  if (classId !== 198) return null;
  const m = /^InitialModule\.startColor\.(min|max)Color\.([rgba])$/.exec(attr);
  // Other particle properties (component enable included) keep the generic reasons.
  if (!m) return null;
  const where = unityPath || "(root)";
  if (!particles) return { unsupported: `${attr} (class 198) on ${where}: no avatar prefab given (--prefab), particle systems unknown` };
  const hit = matchNode(particles.chains, unityPath.split("/"));
  const e = hit ? particles.byNode.get(hit.node) : undefined;
  if (!e) return { unsupported: `${attr} (class 198) on ${where}: no imported particle system there` };
  return { action: { kind: "particle", emitter: e.id, prop: `startColor.${m[1]}.${"rgba".indexOf(m[2])}`, value: Math.min(1, Math.max(0, value)) } };
}

/** Embed emitter textures into the BIN payload and write the block. */
export function finishParticles(json, bin, emitters) {
  const parts = [bin];
  let len = bin.length;
  const texOf = new Map();
  const out = [];
  for (const e of emitters) {
    const { textureFile, ...rest } = e.render;
    const em = { ...e, render: rest };
    if (textureFile) {
      if (!texOf.has(textureFile)) {
        const data = readFileSync(textureFile);
        const pad = (4 - (len % 4)) % 4;
        if (pad) { parts.push(Buffer.alloc(pad)); len += pad; }
        (json.bufferViews ??= []).push({ buffer: 0, byteOffset: len, byteLength: data.length });
        parts.push(data);
        len += data.length;
        (json.images ??= []).push({ name: `particle-${path.basename(textureFile, path.extname(textureFile))}`, bufferView: json.bufferViews.length - 1, mimeType: MIME[path.extname(textureFile).toLowerCase()] });
        (json.textures ??= []).push({ source: json.images.length - 1 });
        texOf.set(textureFile, json.textures.length - 1);
      }
      em.render.texture = texOf.get(textureFile);
    }
    out.push(em);
  }
  const pad = (4 - (len % 4)) % 4;
  if (pad) parts.push(Buffer.alloc(pad));
  const outBin = Buffer.concat(parts);
  json.buffers[0].byteLength = outBin.length;
  json.extras = { ...(json.extras ?? {}), bawthubParticles: { version: PARTICLES_VERSION, source: "unity-particle-system", emitters: out } };
  return outBin;
}
