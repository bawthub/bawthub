#!/usr/bin/env node
// Import an avatar's VRChat Expressions menu as BawtHub model-defined viewer
// controls.
//
// Reads (YAML text only; never runs Unity code):
//   - the root VRCExpressionsMenu asset and every submenu it reaches
//   - the VRCExpressionParameters asset (types, defaults, saved)
//   - the FX AnimatorController (layers, states, transitions, blend trees,
//     VRCAvatarParameterDriver behaviours)
//   - the .anim clips the controller uses
// and a target VRM/GLB. For every menu control it works out what the avatar
// looks like with that control on versus the parameter defaults, resolves
// each animated property against the VRM (node visibility, morph targets,
// Poiyomi UV-tile dissolve through a declared tile -> morph mapping, and
// full-UV Poiyomi decals as Style layers, see poiyomi-style.mjs), and
// writes a versioned `extras.bawthubControls` block into a COPY of the VRM.
// Every control lands as supported, partial or unsupported with reasons;
// nothing is dropped silently. The block is BawtHub metadata, not VRM.
//
// Usage:
//   node scripts/vrchat-controls.mjs --menu Menu.asset --params Params.asset \
//     --fx FX.controller --assets <dir with .asset/.anim + .meta> \
//     --vrm in.vrm --out out.vrm [--map map.json] [--report report.json] \
//     [--prefab Avatar.prefab]
//
// --prefab: the avatar prefab; its particle systems (and those of prefabs it
// instantiates, found through --assets) become `extras.bawthubParticles`
// emitters on their VRM nodes, and clips that recolour them become
// "particle" actions (see vrchat-particles.mjs).
//
// map.json (optional, per model, declared by whoever prepared the VRM):
//   { "paths": { "<unity path>": "<VRM node name>" },
//     "uvTiles": { "<unity path>": { "<row>_<col>": "<morph name>" | "@hide" } } }
// Tile keys are "<row>_<col>" or "<row>_<col>_<MaterialSuffix>" (Poiyomi
// drops spaces from the material name). "@hide" hides the whole node;
// "@material:<glTF material name>" hides that material's primitives.
//   "style": { "<menu parameter>": { "<VRM Style control id>": [[value, amount], ...],
//     "@keep": ["<Poiyomi property>"], "@note": "<report reason>" } }
// binds a parameter to Style controls the VRM already has: amounts are
// interpolated over the parameter value (choice controls take the option
// index), and the material properties it animates resolve to those controls
// instead of new layers. "@keep" properties still resolve normally.
//   "startup": { "<menu parameter>": <value> }
// is the look a viewer with nothing saved starts in (a complete outfit when
// the FX defaults are a bare one). The FX defaults stay the import and layer
// baseline; saved and explicit values still win.
//   "legacy": { "<menu parameter>": <value> }
// is what a look saved before this import applies (the viewer leaves every
// other target on the file's state): set the parameters that drive parts the
// previous model didn't draw to the values that hide them.
//   "skin": ["<VRM node name>", ...]
// names the body nodes whose hides can sit under a garment (default: the
// nodes the VRM expressions drive); see "Skin coverage" below.

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { PoiStyle, readPoiMaterials, tileSource } from "./poiyomi-style.mjs";
import { finishParticles, importParticles, resolveParticleProp } from "./vrchat-particles.mjs";

export const BLOCK_VERSION = 1;

// ─── Unity YAML (the subset Unity writes) ───────────────────────────────────

function scalar(raw) {
  const s = raw.trim();
  if (s === "") return "";
  if (s.startsWith("{") && s.endsWith("}")) return flowMap(s);
  if (s === "[]") return [];
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  // Unity fileIDs are 64-bit; keep big integers exact as strings.
  if (/^-?\d{16,}$/.test(s)) return s;
  if (/^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(s)) return Number(s);
  return s;
}

function flowMap(s) {
  const out = {};
  for (const part of s.slice(1, -1).split(",")) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = scalar(part.slice(i + 1));
  }
  return out;
}

/** A UV-tile material split out of a source material shares its Style layers. */
export function propagateTileStyle(json) {
  const mats = json.extras?.bawthubStyle?.materials;
  if (!mats) return;
  for (const m of json.materials ?? []) {
    const base = tileSource(m.name ?? "");
    if (base !== m.name && mats[base] && !mats[m.name]) mats[m.name] = structuredClone(mats[base]);
  }
}

/** Parse one Unity YAML document body into plain objects. */
export function parseUnityYaml(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "" && !l.trimStart().startsWith("#"));
  let i = 0;
  const indentOf = (l) => l.length - l.trimStart().length;

  // Parse a block (map or sequence) whose items sit at `indent`.
  function block(indent) {
    if (i >= lines.length) return null;
    const first = lines[i];
    if (indentOf(first) === indent && first.trimStart().startsWith("- ") || first.trim() === "-") return seq(indent);
    return map(indent);
  }

  function readValue(rest, keyIndent) {
    if (rest !== "") {
      let v = rest;
      // Long plain scalars wrap onto more-indented lines without a key. A
      // flow map ("{fileID: 1, guid: x,\n  type: 2}") wraps until its brace
      // closes, and its continuation does look like a key.
      const openFlow = () => v.trimStart().startsWith("{") && !v.trimEnd().endsWith("}");
      while (i < lines.length && indentOf(lines[i]) > keyIndent && (openFlow() || !/^\s*(- |[^\s:][^:]*:(\s|$))/.test(lines[i]))) {
        v += " " + lines[i].trim();
        i++;
      }
      return scalar(v);
    }
    if (i >= lines.length) return null;
    const next = lines[i];
    const ni = indentOf(next);
    // Unity writes sequences at the same indent as their key.
    if (ni === keyIndent && next.trimStart().startsWith("- ")) return seq(ni);
    if (ni > keyIndent) return block(ni);
    return null;
  }

  function map(indent, firstLineRest) {
    const out = {};
    let pending = firstLineRest;
    while (pending !== undefined || i < lines.length) {
      let line;
      if (pending !== undefined) { line = pending; pending = undefined; }
      else {
        line = lines[i];
        if (indentOf(line) !== indent || line.trimStart().startsWith("- ")) break;
        i++;
        line = line.trimStart();
      }
      const m = /^([^:]+?):(?:\s+(.*)|$)/.exec(line);
      if (!m) continue;
      out[m[1].trim()] = readValue(m[2] ?? "", indent);
    }
    return out;
  }

  function seq(indent) {
    const out = [];
    while (i < lines.length && indentOf(lines[i]) === indent && lines[i].trimStart().startsWith("-")) {
      const rest = lines[i].trimStart().replace(/^-\s?/, "");
      i++;
      if (/^[^{\s'"][^:]*:(\s|$)/.test(rest)) out.push(map(indent + 2, rest));
      else out.push(scalar(rest));
    }
    return out;
  }

  return map(0) ?? {};
}

/** Split a Unity asset file into its `--- !u!CLASS &FILEID` documents. */
export function parseUnityFile(text) {
  const docs = new Map();
  const re = /^--- !u!(\d+) &(-?\d+)[^\n]*\n/gm;
  const heads = [...text.matchAll(re)];
  heads.forEach((h, k) => {
    const start = h.index + h[0].length;
    const end = k + 1 < heads.length ? heads[k + 1].index : text.length;
    const body = parseUnityYaml(text.slice(start, end));
    const type = Object.keys(body)[0];
    docs.set(String(h[2]), { classId: Number(h[1]), type, data: body[type] ?? {} });
  });
  return docs;
}

// ─── Asset lookup by GUID ───────────────────────────────────────────────────

export function indexAssets(dirs) {
  const byGuid = new Map();
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (name.endsWith(".meta")) {
        const g = /guid: (\w+)/.exec(readFileSync(p, "utf8"));
        const asset = p.slice(0, -5);
        if (g && existsSync(asset) && statSync(asset).isFile()) byGuid.set(g[1], asset);
      }
    }
  };
  for (const d of dirs) walk(d);
  return byGuid;
}

// ─── Menu and parameters ────────────────────────────────────────────────────

const MENU_TYPES = { 0: "button", 101: "button", 102: "toggle", 103: "submenu", 201: "twoAxis", 202: "fourAxis", 203: "radial" };
const PARAM_TYPES = { 0: "int", 1: "float", 2: "bool" };

function menuDoc(file) {
  const docs = parseUnityFile(readFileSync(file, "utf8"));
  return [...docs.values()].find((d) => d.classId === 114)?.data ?? {};
}

/** Walk the menu tree. Returns leaf controls with their submenu path plus
 *  any submenus that could not be read. */
export function readMenu(rootFile, byGuid) {
  const controls = [];
  const problems = [];
  const walk = (file, group, seen) => {
    const doc = menuDoc(file);
    for (const c of doc.controls ?? []) {
      const type = MENU_TYPES[c.type] ?? `type${c.type}`;
      const name = String(c.name ?? "").trim() || "(unnamed)";
      const param = String(c.parameter?.name ?? "").trim();
      if (type === "submenu") {
        const guid = c.subMenu?.guid;
        const sub = guid ? byGuid.get(guid) : undefined;
        // A submenu entry can also set a parameter while open; record it.
        if (param) controls.push({ group, label: name, type, param, value: Number(c.value ?? 1), subParams: [] });
        if (!sub) {
          problems.push({ group: [...group, name], reason: guid ? `submenu asset ${guid} not found` : "submenu has no asset" });
        } else if (!seen.has(sub)) {
          walk(sub, [...group, name], new Set([...seen, sub]));
        }
        continue;
      }
      controls.push({
        group, label: name, type, param, value: Number(c.value ?? 1),
        subParams: (c.subParameters ?? []).map((s) => String(s?.name ?? "").trim()).filter(Boolean),
      });
    }
  };
  walk(rootFile, [], new Set([rootFile]));
  return { controls, problems };
}

export function readParameters(file) {
  const doc = menuDoc(file);
  const out = new Map();
  for (const p of doc.parameters ?? []) {
    const name = String(p.name ?? "").trim();
    if (!name) continue;
    out.set(name, { name, type: PARAM_TYPES[p.valueType] ?? "float", default: Number(p.defaultValue ?? 0), saved: Number(p.saved ?? 0) === 1 });
  }
  return out;
}

// ─── Animation clips ────────────────────────────────────────────────────────

/** Property key -> value at time 0 for every float curve in a clip. */
export function readClip(file) {
  const docs = parseUnityFile(readFileSync(file, "utf8"));
  const clip = [...docs.values()].find((d) => d.classId === 74)?.data ?? {};
  const props = new Map();
  for (const c of clip.m_FloatCurves ?? []) {
    const keys = c.curve?.m_Curve ?? [];
    if (!keys.length) continue;
    props.set(propKey(String(c.path ?? ""), String(c.attribute ?? ""), Number(c.classID ?? 0)), Number(keys[0].value ?? 0));
  }
  const pptr = (clip.m_PPtrCurves ?? []).map((c) => propKey(String(c.path ?? ""), String(c.attribute ?? ""), Number(c.classID ?? 0)));
  return { props, pptr };
}

export function propKey(p, attribute, classId) {
  return JSON.stringify([p, attribute, classId]);
}

// ─── FX controller simulation ───────────────────────────────────────────────

const ref = (r) => (r && r.fileID !== undefined && String(r.fileID) !== "0" ? String(r.fileID) : null);

export class FxController {
  constructor(file, byGuid) {
    this.docs = parseUnityFile(readFileSync(file, "utf8"));
    this.byGuid = byGuid;
    this.clipCache = new Map();
    this.notes = new Set();
    const ctl = [...this.docs.values()].find((d) => d.classId === 91)?.data ?? {};
    this.params = new Map();
    for (const p of ctl.m_AnimatorParameters ?? []) {
      const type = { 1: "float", 3: "int", 4: "bool", 9: "trigger" }[p.m_Type] ?? "float";
      const def = type === "float" ? Number(p.m_DefaultFloat ?? 0) : type === "int" ? Number(p.m_DefaultInt ?? 0) : Number(p.m_DefaultBool ?? 0);
      this.params.set(String(p.m_Name), { type, default: def });
    }
    this.layers = (ctl.m_AnimatorLayers ?? []).map((l) => ({ name: String(l.m_Name ?? ""), machine: ref(l.m_StateMachine) })).filter((l) => l.machine);
    this.readParams = new Set();
    for (const d of this.docs.values()) {
      if (d.classId === 1101 || d.classId === 1109) for (const c of d.data.m_Conditions ?? []) this.readParams.add(String(c.m_ConditionEvent));
      if (d.classId === 206) {
        this.readParams.add(String(d.data.m_BlendParameter));
        if (d.data.m_BlendType === 4) for (const ch of d.data.m_Childs ?? []) this.readParams.add(String(ch.m_DirectBlendParameter));
      }
    }
  }

  doc(id) { return id ? this.docs.get(id) : undefined; }

  /** Parameters tested alongside `param` in the same transition. */
  coParams(param) {
    const out = new Set();
    for (const d of this.docs.values()) {
      if (d.classId !== 1101 && d.classId !== 1109) continue;
      const names = (d.data.m_Conditions ?? []).map((c) => String(c.m_ConditionEvent));
      if (names.includes(param)) for (const n of names) if (n !== param) out.add(n);
    }
    return [...out].sort();
  }

  clip(motion) {
    const guid = motion?.guid;
    if (!guid) return null;
    if (!this.clipCache.has(guid)) {
      const file = this.byGuid.get(guid);
      this.clipCache.set(guid, file && file.endsWith(".anim") ? readClip(file) : null);
      if (!file) this.notes.add(`clip ${guid} not found`);
    }
    return this.clipCache.get(guid);
  }

  /** Evaluate a motion (clip or blend tree) at the given parameter values. */
  motionProps(motion, values, out, weight = 1) {
    if (!motion) return;
    if (motion.guid) {
      const c = this.clip(motion);
      if (!c) return;
      for (const [k, v] of c.props) out.set(k, (out.get(k) ?? 0) + v * weight);
      for (const k of c.pptr) out.set(`pptr:${k}`, 1);
      return;
    }
    const d = this.doc(ref(motion));
    if (!d || d.classId !== 206) return;
    const t = d.data;
    const kids = t.m_Childs ?? [];
    if (t.m_BlendType === 4) {
      for (const ch of kids) this.motionProps(ch.m_Motion, values, out, weight * (values.get(String(ch.m_DirectBlendParameter)) ?? 0));
      return;
    }
    if (t.m_BlendType !== 0) { this.notes.add(`2D blend tree ${t.m_Name} evaluated at its first child`); this.motionProps(kids[0]?.m_Motion, values, out, weight); return; }
    const x = values.get(String(t.m_BlendParameter)) ?? 0;
    const sorted = [...kids].sort((a, b) => Number(a.m_Threshold) - Number(b.m_Threshold));
    if (!sorted.length) return;
    if (x <= Number(sorted[0].m_Threshold)) return this.motionProps(sorted[0].m_Motion, values, out, weight);
    for (let k = 1; k < sorted.length; k++) {
      const a = sorted[k - 1], b = sorted[k];
      const ta = Number(a.m_Threshold), tb = Number(b.m_Threshold);
      if (x <= tb) {
        const f = tb === ta ? 1 : (x - ta) / (tb - ta);
        // Blend property by property: a property only one side animates keeps
        // that side's value, as Unity does with write defaults off.
        const pa = new Map(), pb = new Map();
        this.motionProps(a.m_Motion, values, pa, 1);
        this.motionProps(b.m_Motion, values, pb, 1);
        for (const k2 of new Set([...pa.keys(), ...pb.keys()])) {
          const va = pa.has(k2) ? pa.get(k2) : pb.get(k2);
          const vb = pb.has(k2) ? pb.get(k2) : pa.get(k2);
          out.set(k2, (out.get(k2) ?? 0) + (va + (vb - va) * f) * weight);
        }
        return;
      }
    }
    this.motionProps(sorted[sorted.length - 1].m_Motion, values, out, weight);
  }

  conditionsHold(conds, values) {
    for (const c of conds ?? []) {
      const p = String(c.m_ConditionEvent);
      const v = values.get(p) ?? 0;
      const t = Number(c.m_EventTreshold ?? 0);
      const ok = { 1: v !== 0, 2: v === 0, 3: v > t, 4: v < t, 6: v === t, 7: v !== t }[c.m_ConditionMode];
      if (!ok) return false;
    }
    return true;
  }

  machineEntry(machineId, values) {
    const m = this.doc(machineId)?.data ?? {};
    for (const tr of m.m_EntryTransitions ?? []) {
      const t = this.doc(ref(tr))?.data;
      if (t && this.conditionsHold(t.m_Conditions, values)) {
        const s = this.transitionTarget(t, values, machineId);
        if (s) return s;
      }
    }
    const def = ref(m.m_DefaultState);
    if (def) return def;
    const firstSub = ref((m.m_ChildStateMachines ?? [])[0]?.m_StateMachine);
    return firstSub ? this.machineEntry(firstSub, values) : null;
  }

  transitionTarget(t, values, rootMachine) {
    if (ref(t.m_DstState)) return ref(t.m_DstState);
    if (ref(t.m_DstStateMachine)) return this.machineEntry(ref(t.m_DstStateMachine), values);
    if (Number(t.m_IsExit) === 1) return this.machineEntry(rootMachine, values);
    return null;
  }

  anyStateTransitions(machineId, out = []) {
    const m = this.doc(machineId)?.data ?? {};
    for (const tr of m.m_AnyStateTransitions ?? []) if (ref(tr)) out.push(ref(tr));
    for (const c of m.m_ChildStateMachines ?? []) if (ref(c.m_StateMachine)) this.anyStateTransitions(ref(c.m_StateMachine), out);
    return out;
  }

  /** Run one layer from entry until it rests. Returns the resting state and
   *  the parameter-driver behaviours on every state it entered. */
  settleLayer(layer, values) {
    let state = this.machineEntry(layer.machine, values);
    const entered = state ? [state] : [];
    const any = this.anyStateTransitions(layer.machine);
    for (let step = 0; step < 32 && state; step++) {
      let next = null;
      for (const id of any) {
        const t = this.doc(id)?.data;
        if (!t || Number(t.m_Mute) === 1 || !this.conditionsHold(t.m_Conditions, values)) continue;
        if ((t.m_Conditions ?? []).length === 0 && !Number(t.m_HasExitTime)) continue;
        const dst = this.transitionTarget(t, values, layer.machine);
        if (dst && (dst !== state || Number(t.m_CanTransitionToSelf) === 1 && false)) { next = dst; break; }
      }
      if (!next) {
        for (const tr of this.doc(state)?.data.m_Transitions ?? []) {
          const t = this.doc(ref(tr))?.data;
          if (!t || Number(t.m_Mute) === 1) continue;
          const conds = t.m_Conditions ?? [];
          if (conds.length === 0 && !Number(t.m_HasExitTime)) continue;
          if (!this.conditionsHold(conds, values)) continue;
          const dst = this.transitionTarget(t, values, layer.machine);
          if (dst && dst !== state) { next = dst; break; }
        }
      }
      if (!next) break;
      if (entered.includes(next)) { state = next; break; }
      state = next;
      entered.push(state);
    }
    const drivers = [];
    for (const s of entered) {
      for (const b of this.doc(s)?.data.m_StateMachineBehaviours ?? []) {
        const bd = this.doc(ref(b))?.data;
        if (bd && Array.isArray(bd.parameters)) drivers.push(...bd.parameters.map((p) => ({ type: Number(p.type ?? 0), name: String(p.name ?? ""), value: Number(p.value ?? 0) })));
      }
    }
    return { state, drivers };
  }

  /** All animated properties with the given parameter values, plus the
   *  parameter-driver operations the resting states run. */
  evaluate(values) {
    const props = new Map();
    const drivers = [];
    for (const layer of this.layers) {
      const { state, drivers: d } = this.settleLayer(layer, values);
      drivers.push(...d);
      const st = this.doc(state)?.data;
      if (!st) continue;
      const lp = new Map();
      this.motionProps(st.m_Motion, values, lp);
      // Later layers override earlier ones, as FX layers do at weight 1.
      for (const [k, v] of lp) props.set(k, v);
    }
    return { props, drivers };
  }
}

// ─── VRM (GLB) ──────────────────────────────────────────────────────────────

export function readGlb(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("not a GLB");
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  const rest = buf.subarray(20 + jsonLen);
  return { json, rest };
}

/** Rewrite the BIN chunk (the first chunk after JSON) through fn. */
function withBin(rest, fn) {
  if (rest.length < 8 || rest.readUInt32LE(4) !== 0x004e4942) throw new Error("GLB has no BIN chunk");
  const len = rest.readUInt32LE(0);
  const bin = fn(rest.subarray(8, 8 + len));
  if (bin.length % 4) throw new Error("BIN chunk must stay 4-byte aligned");
  const head = Buffer.alloc(8);
  head.writeUInt32LE(bin.length, 0);
  head.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, bin, rest.subarray(8 + len)]);
}

export function writeGlb(json, rest) {
  let s = Buffer.from(JSON.stringify(json), "utf8");
  const pad = (4 - (s.length % 4)) % 4;
  s = Buffer.concat([s, Buffer.alloc(pad, 0x20)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + s.length + rest.length, 8);
  head.writeUInt32LE(s.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([head, s, rest]);
}

function morphNames(json, meshIndex) {
  const m = json.meshes?.[meshIndex];
  if (!m) return [];
  return m.extras?.targetNames ?? m.primitives?.[0]?.extras?.targetNames ?? [];
}

/** Index VRM nodes by name for binding resolution. */
export function vrmIndex(json) {
  const nodes = new Map();
  const list = json.nodes ?? [];
  const parent = new Map();
  list.forEach((n, i) => (n.children ?? []).forEach((c) => parent.set(c, i)));
  const pathOf = (i) => {
    const parts = [];
    for (let k = i, guard = 0; k !== undefined && guard < list.length; k = parent.get(k), guard++) parts.unshift(list[k]?.name ?? "");
    return parts.join("/");
  };
  // Names shared by several nodes (a "Fire" under each hand) can't address
  // one of them; those resolve by Unity path to an index key "#<n>".
  const dupes = new Map();
  list.forEach((n, i) => {
    if (typeof n.name !== "string") return;
    const materials = n.mesh === undefined ? [] : (json.meshes?.[n.mesh]?.primitives ?? [])
      .map((pr) => json.materials?.[pr.material]?.name).filter((x) => typeof x === "string");
    const entry = { index: i, path: pathOf(i), morphs: n.mesh !== undefined ? morphNames(json, n.mesh) : [], materials, hasMesh: n.mesh !== undefined || !!(n.children ?? []).length };
    nodes.set(`#${i}`, entry);
    if (nodes.has(n.name)) dupes.set(n.name, [...(dupes.get(n.name) ?? [nodes.get(n.name)]), entry]);
    else nodes.set(n.name, entry); // first wins, as in the viewer
  });
  nodes.dupes = dupes;
  return nodes;
}

/** VRM key for a Unity path: the path or leaf name when it names one node,
 *  "#<index>" when a shared leaf name is settled by the path, else null or
 *  { ambiguous } when several nodes still match. */
export function findVrmNode(vrm, unityPath) {
  if (vrm.has(unityPath) && !vrm.dupes?.has(unityPath)) return unityPath;
  const leaf = unityPath.split("/").pop();
  const same = vrm.dupes?.get(leaf);
  if (!same) return vrm.has(leaf) ? leaf : null;
  const hits = same.filter((e) => e.path === unityPath || e.path.endsWith(`/${unityPath}`));
  return hits.length === 1 ? `#${hits[0].index}` : { ambiguous: hits.length || same.length };
}

// ─── Binding resolution ─────────────────────────────────────────────────────

// Poiyomi hides a UV tile two ways: UV Tile Dissolve alpha and UDIM Discard
// ("_UDIMDiscardRow<r>_<c>"). Both read the second UV set and 1 = hidden.
const UV_TILE = /^material\._(?:UVTileDissolveAlpha|UDIMDiscard)_?Row(\d+)_(\d+)(?:_(.*))?$/;

/** Turn one animated property into a viewer action, or a reason it can't be. */
export function resolveProp(key, value, vrm, map = {}, poi = null, particles = null) {
  if (key.startsWith("pptr:")) {
    const [p, attr] = JSON.parse(key.slice(5));
    return { unsupported: `object swap ${attr} on ${p || "(root)"}: swapped assets are not in the VRM` };
  }
  const [unityPath, attr, classId] = JSON.parse(key);
  const particle = resolveParticleProp(particles, unityPath, attr, classId, value);
  if (particle) return particle;
  const leaf = unityPath.split("/").pop();
  const where = unityPath || "(root)";
  const mapped = map.paths && Object.hasOwn(map.paths, unityPath) ? map.paths[unityPath] : undefined;
  if (mapped !== undefined && !vrm.has(mapped)) return { unsupported: `${attr} on ${where}: mapped node ${mapped} not in the VRM` };
  const found = mapped ?? findVrmNode(vrm, unityPath);
  if (found && typeof found === "object") return { unsupported: `${attr} on ${where}: ${found.ambiguous} VRM nodes are named ${leaf}; map the path to one` };
  const nodeName = found;
  if (attr === "m_IsActive") {
    if (!nodeName) return { unsupported: `show/hide ${where}: no such node in the VRM` };
    return { action: { kind: "visible", node: nodeName, value: value >= 0.5 ? 1 : 0 } };
  }
  if (attr.startsWith("blendShape.")) {
    const morph = attr.slice(11);
    if (!nodeName) return { unsupported: `shape ${morph} on ${where}: no such node in the VRM` };
    if (!vrm.get(nodeName).morphs.includes(morph)) return { unsupported: `shape ${morph} on ${where}: morph not in the VRM` };
    return { action: { kind: "morph", node: nodeName, morph, value: Math.min(1, Math.max(0, value / 100)) } };
  }
  const tile = UV_TILE.exec(attr);
  if (tile) {
    const t = `${tile[1]}_${tile[2]}`;
    // A node can hold several materials with their own tiles; a key with the
    // material suffix ("0_1_LegBelts") wins over the bare tile ("0_1").
    const tiles = map.uvTiles?.[unityPath] ?? map.uvTiles?.[leaf] ?? {};
    const declared = (tile[3] ? tiles[`${t}_${tile[3]}`] : undefined) ?? tiles[t];
    // Without a declared mapping, the "<material> UV tile r_c" materials
    // bake-vrm-morphs.mjs split out on that node are the tile.
    if (!declared && nodeName) {
      // A material-suffixed property ("…_Row0_1_LegBelts") only covers that
      // material's pieces when the suffix names one of them.
      const pieces = vrm.get(nodeName).materials.filter((m) => m.endsWith(` UV tile ${t}`));
      const own = tile[3] ? pieces.filter((m) => tile[3].replace(/\s+/g, "") === tileSource(m).replace(/\s+/g, "")) : [];
      const split = own.length ? own : pieces;
      if (split.length) {
        const hidden = Math.min(1, Math.max(0, value)) >= 0.5;
        return { actions: [...new Set(split)].map((material) => ({ kind: "materialVisible", node: nodeName, material, value: hidden ? 0 : 1 })) };
      }
    }
    const target = declared;
    if (!target) return { unsupported: `UV tile ${t} dissolve on ${where}: no tile mapping declared` };
    if (!nodeName) return { unsupported: `UV tile ${t} dissolve on ${where}: no such node in the VRM` };
    const alpha = Math.min(1, Math.max(0, value));
    if (target === "@hide") return { action: { kind: "visible", node: nodeName, value: alpha >= 0.5 ? 0 : 1 } };
    if (target.startsWith("@material:") && !vrm.get(nodeName).materials.includes(target.slice(10))) {
      return { unsupported: `UV tile ${t} on ${where}: mapped material ${target.slice(10)} not on ${nodeName}` };
    }
    if (target.startsWith("@material:")) return { action: { kind: "materialVisible", node: nodeName, material: target.slice(10), value: alpha >= 0.5 ? 0 : 1 } };
    if (!vrm.get(nodeName).morphs.includes(target)) return { unsupported: `UV tile ${t} on ${where}: mapped morph ${target} not in the VRM` };
    // Poiyomi tile alpha 1 = dissolved; the hide morph collapses the tile.
    return { action: { kind: "morph", node: nodeName, morph: target, value: alpha } };
  }
  if (attr.startsWith("material.")) {
    if (poi) return poi.resolve(where, nodeName, attr, value);
    return { unsupported: `shader property ${attr.slice(9)} on ${where}: Poiyomi material animation, not in the VRM` };
  }
  if (attr === "m_Enabled") {
    return { unsupported: `component enable (class ${classId}) on ${where}: components are not in the VRM` };
  }
  return { unsupported: `${attr} (class ${classId}) on ${where}: property not supported` };
}

// ─── Import ─────────────────────────────────────────────────────────────────

const EPS = 1e-4;

function diffProps(base, next) {
  const out = new Map();
  for (const [k, v] of next) if (!base.has(k) || Math.abs(base.get(k) - v) > EPS) out.set(k, v);
  return out;
}

/** Group a set of property values into viewer actions plus unsupported reasons. */
function resolveAll(props, vrm, map, poi, particles) {
  const actions = [];
  const reasons = new Set();
  for (const [k, v] of props) {
    const r = resolveProp(k, v, vrm, map, poi, particles);
    if (r.action) actions.push(r.action);
    else if (r.actions) actions.push(...r.actions);
    else if (!r.ignore) reasons.add(r.unsupported);
  }
  return { actions: mergeActions(actions), reasons: [...reasons].sort() };
}

/** Several tiles can map to one morph; the most-hidden wins. */
function mergeActions(actions) {
  const byKey = new Map();
  const target = (a, sep = "") => `${a.node ?? a.control ?? a.emitter}${sep}${a.morph ?? a.material ?? a.prop ?? ""}`;
  for (const a of actions) {
    const k = `${a.kind}|${target(a, "|")}`;
    const prev = byKey.get(k);
    if (!prev) byKey.set(k, a);
    else if (a.kind === "morph" || a.kind === "style") prev.value = Math.max(prev.value, a.value);
    else prev.value = Math.min(prev.value, a.value);
  }
  return [...byKey.values()].sort((a, b) => `${a.kind}${target(a)}`.localeCompare(`${b.kind}${target(b)}`));
}

const FLOAT_SAMPLES = [0, 0.25, 0.5, 0.75, 1];

function slug(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "control";
}

/** Build the controls block and the import report.
 *
 * Model: the viewer holds one value per expression parameter. For each
 * parameter the block carries a table of sampled values -> absolute actions
 * for every property that parameter changes (other parameters at their
 * defaults). The viewer applies the baseline (everything at defaults), then
 * each parameter's entry for its current value. Toggles flip a parameter
 * between the control's value and 0, as VRChat does; presets apply the fixed
 * values their parameter drivers set. */
export function importControls({ menu, params, fx, vrmJson, map = {}, poi = null, particles = null }) {
  const vrm = poi?.vrm ?? vrmIndex(vrmJson);
  const defaults = new Map();
  for (const [n, p] of fx.params) defaults.set(n, p.default);
  for (const [n, p] of params) defaults.set(n, p.default);
  // Parameters bound to the model's own Style controls (map.json `style`).
  poi?.bindParams(fx, defaults);
  const bound = (param, value) => poi?.bindingActions(param, value) ?? [];
  const base = fx.evaluate(defaults);
  const baseDrivers = new Set(base.drivers.map((d) => JSON.stringify(d)));

  const evalCache = new Map();
  const evalAt = (param, value, when = null) => {
    const k = `${param}=${value}${when ? `|${JSON.stringify(when)}` : ""}`;
    if (!evalCache.has(k)) {
      const vals = new Map(defaults);
      for (const [n, v] of Object.entries(when ?? {})) vals.set(n, v);
      vals.set(param, value);
      let r = fx.evaluate(vals);
      // Drivers that also run at defaults are not this value's doing.
      let drivers = r.drivers.filter((d) => !baseDrivers.has(JSON.stringify(d)));
      // Fixed-value drivers change other parameters (e.g. one garment
      // switching another off); settle them a few rounds, as VRChat would.
      const allDrivers = [...drivers];
      for (let round = 0; round < 4; round++) {
        let changed = false;
        for (const d of drivers) {
          if (d.type !== 0 || d.name === param || vals.get(d.name) === d.value) continue;
          vals.set(d.name, d.value);
          changed = true;
        }
        if (!changed) break;
        r = fx.evaluate(vals);
        drivers = r.drivers.filter((d) => !baseDrivers.has(JSON.stringify(d)));
        for (const d of drivers) if (!allDrivers.some((x) => JSON.stringify(x) === JSON.stringify(d))) allDrivers.push(d);
      }
      evalCache.set(k, { props: r.props, drivers: allDrivers.filter((d) => d.name !== param) });
    }
    return evalCache.get(k);
  };
  /** Resolved actions and reasons for the properties that differ between
   *  two values of a parameter. */
  const between = (param, a, b) => {
    const pa = evalAt(param, a).props, pb = evalAt(param, b).props;
    const keys = new Set([...diffProps(pa, pb).keys(), ...diffProps(pb, pa).keys()]);
    const at = (props) => {
      const m = new Map();
      for (const k of keys) { const v = props.get(k) ?? base.props.get(k); if (v !== undefined) m.set(k, v); }
      return resolveAll(m, vrm, map, poi, particles);
    };
    const ra = at(pa), rb = at(pb);
    const same = JSON.stringify(ra.actions) === JSON.stringify(rb.actions) && JSON.stringify(bound(param, a)) === JSON.stringify(bound(param, b));
    return { changes: !same, reasons: [...new Set([...ra.reasons, ...rb.reasons, ...(poi?.bindingReasons(param) ?? [])])].sort() };
  };

  /** Smallest set of other parameters (those its layer checks) that makes
   *  `param` = onValue change something; null when none does. */
  const conditional = new Map();
  const conditionFor = (param, onValue) => {
    // Only expression parameters can be gates: the viewer stores and sets those.
    const others = fx.coParams(param).filter((n) => params.has(n)).slice(0, 6);
    const alt = (n) => (params.get(n)?.type === "float" ? (defaults.get(n) >= 0.5 ? 0 : 1) : defaults.get(n) ? 0 : 1);
    const subsets = [];
    for (let m = 1; m < 1 << others.length; m++) subsets.push(others.filter((_, i) => m & (1 << i)));
    subsets.sort((a, b) => a.length - b.length);
    for (const sub of subsets) {
      const when = Object.fromEntries(sub.map((n) => [n, alt(n)]));
      const on = evalAt(param, onValue, when).props, off = evalAt(param, 0, when).props;
      const keys = new Set([...diffProps(on, off).keys(), ...diffProps(off, on).keys()]);
      if (!keys.size) continue;
      const pick = (props) => { const m = new Map(); for (const k of keys) { const v = props.get(k) ?? base.props.get(k); if (v !== undefined) m.set(k, v); } return resolveAll(m, vrm, map, poi); };
      const ron = pick(on), roff = pick(off);
      if (JSON.stringify(ron.actions) === JSON.stringify(roff.actions)) continue;
      if (!conditional.has(param)) conditional.set(param, []);
      conditional.get(param).push({ at: onValue, when, actions: ron.actions }, { at: 0, when, actions: roff.actions });
      return { when, reasons: [...new Set([...ron.reasons, ...roff.reasons])] };
    }
    return null;
  };

  const usedParams = new Map();
  const sampleValues = new Map();
  const addSample = (name, v) => { if (!sampleValues.has(name)) sampleValues.set(name, new Set()); sampleValues.get(name).add(v); };
  const controls = [];
  const ids = new Set();
  for (const c of menu.controls) {
    let id = slug([...c.group, c.label].join(" "));
    for (let n = 2; ids.has(id); n++) id = `${slug([...c.group, c.label].join(" "))}-${n}`;
    ids.add(id);
    const out = { id, label: c.label, group: c.group, menuType: c.type, param: c.param || undefined, value: c.value };
    const reasons = [];
    const p = c.param ? params.get(c.param) : undefined;
    let kind = null;
    let changes = false;
    const sets = [];
    if (c.type === "twoAxis" || c.type === "fourAxis") {
      reasons.push(`${c.type === "twoAxis" ? "two" : "four"}-axis puppet: joystick controls have no viewer row`);
    } else if (c.type === "submenu") {
      reasons.push("submenu that sets a parameter while open");
    } else if (c.type === "radial") {
      const sp = c.subParams[0];
      const sparam = sp ? params.get(sp) : undefined;
      if (!sp || !sparam) reasons.push(sp ? `parameter ${sp} is not an expression parameter` : "radial puppet has no parameter");
      else if (!fx.readParams.has(sp)) reasons.push(`no FX layer reads ${sp} (it may drive another controller)`);
      else {
        out.param = sp;
        kind = "slider";
        const r = between(sp, 0, 1);
        changes = r.changes;
        reasons.push(...r.reasons);
        usedParams.set(sp, sparam);
        for (const v of FLOAT_SAMPLES) addSample(sp, v);
      }
    } else if (!c.param) {
      reasons.push(`${c.type} has no parameter`);
    } else if (!p) {
      reasons.push(`parameter ${c.param} is not an expression parameter`);
    } else if (!fx.readParams.has(c.param)) {
      reasons.push(`no FX layer reads ${c.param} (it may drive another controller)`);
    } else {
      const onValue = p.type === "bool" ? 1 : c.value;
      // An int option that writes 0 ("No Tattoos") is measured against the
      // parameter's default, not against itself.
      const offValue = p.type !== "bool" && onValue === 0 ? p.default : 0;
      const e = evalAt(c.param, onValue);
      for (const d of e.drivers) {
        if (d.type === 0 && params.has(d.name)) sets.push({ param: d.name, value: d.value });
        else if (d.type === 0) reasons.push(`preset sets ${d.name}, which is not an expression parameter`);
        else reasons.push(`preset ${["set", "adds to", "randomises", "copies"][d.type] ?? "changes"} ${d.name}: only fixed values are supported`);
      }
      if (c.type === "button") {
        kind = sets.length ? "preset" : null;
        if (!sets.length) reasons.push("momentary button: only acts while held");
      } else {
        kind = "toggle";
        const r = between(c.param, onValue, offValue);
        changes = r.changes;
        reasons.push(...r.reasons);
        usedParams.set(c.param, p);
        addSample(c.param, onValue);
        addSample(c.param, offValue);
      }
    }
    const uniqueReasons = [...new Set(reasons)].sort();
    // A toggle whose layer also requires other parameters (a garment that
    // only shows with another one off) gets conditional effect rows.
    if (kind === "toggle" && !changes && !sets.length && !uniqueReasons.length) {
      const cond = conditionFor(out.param, p.type === "bool" ? 1 : c.value);
      if (cond) {
        changes = true;
        uniqueReasons.push(...cond.reasons);
      }
    }
    const hasEffect = changes || sets.length > 0;
    if (kind && !hasEffect && !uniqueReasons.length) {
      const others = fx.coParams(out.param);
      uniqueReasons.push(others.length
        ? `changes nothing with other parameters at their defaults; its layer also checks ${others.join(", ")}`
        : "changes nothing the FX layers animate");
    }
    out.status = kind && hasEffect ? (uniqueReasons.length ? "partial" : "supported") : "unsupported";
    if (out.status !== "unsupported") {
      out.kind = kind;
      if (sets.length) out.sets = sets;
    }
    if (uniqueReasons.length) out.reasons = uniqueReasons;
    controls.push(out);
  }

  // An int option that picks the parameter's default ("Regular Fire") changes
  // nothing from defaults, but it is how the menu returns from its sibling
  // options on the same parameter, so it is a real choice.
  for (const c of controls) {
    const p = c.param ? params.get(c.param) : undefined;
    if (c.status !== "unsupported" || c.menuType !== "toggle" || p?.type !== "int" || c.value !== p.default) continue;
    if (!(c.reasons ?? []).every((r) => r.startsWith("changes nothing"))) continue;
    if (!controls.some((o) => o !== c && o.param === c.param && o.kind === "toggle" && o.status !== "unsupported")) continue;
    c.status = "supported";
    c.kind = "toggle";
    delete c.reasons;
    usedParams.set(c.param, p);
    addSample(c.param, c.value);
  }

  // Parameters presets set need tables too, even without a menu row.
  for (const c of controls) for (const s of c.sets ?? []) {
    const p = params.get(s.param);
    if (!fx.readParams.has(p.name)) continue;
    usedParams.set(p.name, p);
    addSample(p.name, s.value);
    if (p.type === "float") for (const v of FLOAT_SAMPLES) addSample(p.name, v);
    else addSample(p.name, 0);
  }
  const paramsOut = [];
  const effects = {};
  for (const [name, p] of [...usedParams].sort((a, b) => a[0].localeCompare(b[0]))) {
    addSample(name, p.default);
    for (const v of poi?.bindingPoints(name) ?? []) addSample(name, v);
    const values = [...sampleValues.get(name)].sort((a, b) => a - b);
    const evals = values.map((v) => evalAt(name, v).props);
    const keys = new Set();
    for (const pr of evals) for (const k of [...diffProps(base.props, pr).keys(), ...diffProps(pr, base.props).keys()]) keys.add(k);
    const tbl = [];
    for (let k = 0; k < values.length; k++) {
      const m = new Map();
      for (const key of keys) { const v = evals[k].get(key) ?? base.props.get(key); if (v !== undefined) m.set(key, v); }
      tbl.push({ at: values[k], actions: mergeActions([...resolveAll(m, vrm, map, poi, particles).actions, ...bound(name, values[k])]) });
    }
    for (const row of conditional.get(name) ?? []) tbl.push(row);
    if (tbl.every((t) => t.actions.length === 0)) continue;
    paramsOut.push({ name, type: p.type, default: p.default, saved: p.saved });
    effects[name] = tbl;
  }
  // Gate parameters a kept conditional row reads must be in the block even
  // when they drive nothing themselves (no menu row of their own).
  const listed = new Set(paramsOut.map((p) => p.name));
  for (const tbl of Object.values(effects)) for (const row of tbl) for (const g of Object.keys(row.when ?? {})) {
    if (listed.has(g)) continue;
    const p = params.get(g);
    paramsOut.push({ name: g, type: p.type, default: p.default, saved: p.saved });
    listed.add(g);
  }
  paramsOut.sort((a, b) => a.name.localeCompare(b.name));
  const kept = new Set(paramsOut.map((p) => p.name));
  for (const c of controls) {
    if (c.sets) {
      const lost = c.sets.filter((s) => !kept.has(s.param) && fx.readParams.has(s.param)).map((s) => s.param);
      c.sets = c.sets.filter((s) => kept.has(s.param));
      // A preset that also sets parameters the viewer can't show only partly works.
      if (c.sets.length && lost.length && c.status === "supported") { c.status = "partial"; c.reasons = [...(c.reasons ?? []), `also sets ${lost.join(", ")}, which change nothing the viewer can show`]; }
    }
    if (c.status !== "unsupported" && c.kind !== "preset" && !kept.has(c.param)) { c.status = "unsupported"; delete c.kind; }
    if (c.kind === "preset" && !c.sets.length) { c.status = "unsupported"; delete c.kind; c.reasons = [...(c.reasons ?? []), "preset sets nothing the viewer can show"]; }
  }
  const baseline = resolveAll(base.props, vrm, map, poi, particles);
  // Submenus that couldn't be read still show up, so nothing is dropped.
  for (const pr of menu.problems) {
    const label = pr.group[pr.group.length - 1];
    let id = slug(pr.group.join(" "));
    for (let n = 2; ids.has(id); n++) id = `${slug(pr.group.join(" "))}-${n}`;
    ids.add(id);
    controls.push({ id, label, group: pr.group.slice(0, -1), menuType: "submenu", status: "unsupported", reasons: [pr.reason] });
  }

  // Style controls the kept tables and baseline actually drive.
  const styleUsed = new Set();
  for (const a of baseline.actions) if (a.kind === "style") styleUsed.add(a.control);
  for (const tbl of Object.values(effects)) for (const e of tbl) for (const a of e.actions) if (a.kind === "style") styleUsed.add(a.control);

  // Startup look (map.json `startup`): kept params whose value differs from the FX default.
  const startup = Object.entries(map.startup ?? {})
    .filter(([n, v]) => kept.has(n) && typeof v === "number" && Number.isFinite(v) && paramsOut.find((p) => p.name === n).default !== v)
    .map(([param, value]) => ({ param, value }));
  // Legacy look (map.json `legacy`): kept params a look saved before this
  // import applies, so parts new to the model keep the old appearance.
  const legacy = Object.entries(map.legacy ?? {})
    .filter(([n, v]) => kept.has(n) && typeof v === "number" && Number.isFinite(v))
    .map(([param, value]) => ({ param, value }));

  const covered = annotateCoverage(baseline.actions, effects, skinNodes(vrmJson, map), Object.fromEntries(paramsOut.map((p) => [p.name, p.default])));

  const block = {
    version: BLOCK_VERSION,
    source: "vrchat-expressions-menu",
    params: paramsOut,
    ...(startup.length ? { startup } : {}),
    ...(legacy.length ? { legacy } : {}),
    baseline: baseline.actions,
    effects,
    controls: controls.map((c) => ({
      id: c.id, label: c.label, group: c.group, status: c.status,
      ...(c.kind ? { kind: c.kind, ...(c.kind !== "preset" ? { param: c.param, value: c.value } : {}) } : {}),
      ...(c.sets?.length ? { sets: c.sets } : {}),
      ...(c.reasons ? { reasons: c.reasons } : {}),
    })),
  };
  const counts = { supported: 0, partial: 0, unsupported: 0 };
  for (const c of controls) counts[c.status]++;
  const reasonCounts = {};
  for (const c of controls) for (const r of c.reasons ?? []) {
    const k = r.replace(/ on .*$/, "").replace(/\b[0-9]+_[0-9]+\b/, "R_C").replace(/shader property \S+/, "shader property").replace(/shape \S+/, "shape").replace(/(parameter|reads|sets|adds to|randomises|copies) \S+/, "$1 X");
    reasonCounts[k] = (reasonCounts[k] ?? 0) + 1;
  }
  const report = {
    total: controls.length, counts, reasonCounts,
    menuProblems: menu.problems,
    baselineUnsupported: baseline.reasons,
    notes: [...fx.notes].sort(),
    covered,
    controls: controls.map((c) => ({ path: [...c.group, c.label].join("/"), menuType: c.menuType, param: c.param, value: c.value, status: c.status, kind: c.kind, sets: c.sets?.length ?? 0, reasons: c.reasons ?? [] })),
  };
  return { block, report, styleUsed };
}

// ─── Skin coverage ──────────────────────────────────────────────────────────
//
// VRChat hides body skin under a garment with the same parameter that shows
// the garment piece (sleeves on → upper-arm skin off). A VRM look can also
// hide the garment node itself, which the FX never does, and then that skin
// hide leaves a hole. A tile hide of skin covered by exactly one garment
// node gets `coveredBy: "<node>"` (in the rows, and the baseline at the
// defaults, that also reveal that node): the viewer
// applies the hide only while that node is shown. The report lists every
// covered part, with a reason when it isn't marked.

/** Names of the body (skin) nodes: map.json `skin`, else the nodes whose
 *  meshes the VRM expressions (face/visemes) drive. */
export function skinNodes(json, map = {}) {
  if (Array.isArray(map.skin)) return new Set(map.skin.filter((n) => typeof n === "string"));
  const meshes = new Set(), nodes = new Set();
  for (const g of json.extensions?.VRM?.blendShapeMaster?.blendShapeGroups ?? []) for (const b of g.binds ?? []) meshes.add(b.mesh);
  for (const grp of Object.values(json.extensions?.VRMC_vrm?.expressions ?? {})) for (const x of Object.values(grp ?? {})) for (const b of x?.morphTargetBinds ?? []) nodes.add(b.node);
  const out = new Set();
  (json.nodes ?? []).forEach((n, i) => {
    if (typeof n.name === "string" && (nodes.has(i) || (n.mesh !== undefined && meshes.has(n.mesh)))) out.add(n.name);
  });
  return out;
}

const HIDE_MORPH = /^hide\b/i;
const partKey = (a) => `${a.kind}|${a.node}|${a.material ?? a.morph ?? ""}`;
/** 1 = hides part of its node, -1 = shows it, 0 = neither (or unknown). */
function hideSense(a) {
  if (a.kind === "materialVisible" || a.kind === "visible") return a.value === 0 ? 1 : a.value === 1 ? -1 : 0;
  if (a.kind === "morph" && HIDE_MORPH.test(a.morph ?? "")) return a.value > 0 ? 1 : a.value === 0 ? -1 : 0;
  return 0;
}

/** Finds skin hides (a tile or hide morph, never the whole body) that an
 *  effect row makes together with revealing part of another node; only parts
 *  the parameter actually changes count. A tile hide with a single cover gets
 *  `coveredBy` only in the rows that reveal that cover, so other choices of
 *  the same parameter (sleeves off, arms hidden anyway) keep it unconditional.
 *  A baseline hide gets it when a row at the parameter defaults (`defaults`:
 *  name → value) makes the same hide and reveals the cover. Mutates the
 *  actions; returns the covered parts for the report. */
export function annotateCoverage(baseline, effects, skin, defaults = {}) {
  const coverOf = new Map();
  const rows = [];
  for (const [param, tbl] of Object.entries(effects)) {
    const values = new Map();
    for (const row of tbl) for (const a of row.actions) {
      const k = partKey(a);
      if (!values.has(k)) values.set(k, new Set());
      values.get(k).add(a.value);
    }
    // A part this table sets to one value in every row isn't its doing.
    const driven = (a) => (values.get(partKey(a))?.size ?? 0) > 1;
    const atDefault = (row) => row.at === defaults[param] && Object.entries(row.when ?? {}).every(([n, v]) => defaults[n] === v);
    for (const row of tbl) {
      const covers = new Set(row.actions.filter((a) => !skin.has(a.node) && driven(a) && hideSense(a) < 0).map((a) => a.node));
      if (!covers.size) continue;
      const hides = row.actions.filter((a) => a.kind !== "visible" && skin.has(a.node) && driven(a) && hideSense(a) > 0);
      for (const a of hides) {
        const k = partKey(a);
        coverOf.set(k, new Set([...(coverOf.get(k) ?? []), ...covers]));
      }
      rows.push({ covers, hides, atDefault: atDefault(row) });
    }
  }
  const single = (a) => {
    const c = coverOf.get(partKey(a));
    return a.kind === "materialVisible" && c?.size === 1 ? [...c][0] : null;
  };
  for (const { covers, hides, atDefault } of rows) for (const a of hides) {
    const c = single(a);
    if (c && covers.has(c)) a.coveredBy = c;
  }
  for (const a of baseline) {
    const c = single(a);
    if (c && hideSense(a) > 0 && rows.some((r) => r.atDefault && r.covers.has(c) && r.hides.some((h) => partKey(h) === partKey(a) && h.value === a.value))) a.coveredBy = c;
  }
  return [...coverOf].map(([k, c]) => {
    const [kind, node, part] = k.split("|");
    const under = [...c].sort();
    const reason = kind !== "materialVisible" ? "hide morph: the viewer only gates tile hides" : under.length > 1 ? "several covering nodes" : undefined;
    return { node, part, under, ...(reason ? { reason } : { coveredBy: under[0] }) };
  }).sort((x, y) => `${x.node}|${x.part}`.localeCompare(`${y.node}|${y.part}`));
}

// ─── CLI ────────────────────────────────────────────────────────────────────

function args(argv) {
  const out = {};
  for (let k = 0; k < argv.length; k++) {
    if (argv[k].startsWith("--")) out[argv[k].slice(2)] = argv[++k];
  }
  return out;
}

export function runImport(a) {
  const assetDirs = (a.assets ?? path.dirname(a.menu)).split(",");
  const byGuid = indexAssets(assetDirs);
  const menu = readMenu(a.menu, byGuid);
  const params = readParameters(a.params);
  const fx = new FxController(a.fx, byGuid);
  // Outputs never land on an input (named or any indexed asset and its .meta)
  // or on each other. Existing files compare by identity (device + inode), so
  // symlinks and hard links are caught; new paths compare by resolved path.
  const id = (f) => {
    try { const st = statSync(f); return `${st.dev}:${st.ino}`; } catch { /* new file */ }
    // A new file: resolve its existing parent so aliased directories match.
    let dir = path.dirname(path.resolve(f));
    try { dir = realpathSync(dir); } catch { /* parent missing; the write will fail anyway */ }
    return `path:${path.join(dir, path.basename(f))}`;
  };
  const inputs = new Set([a.vrm, a.menu, a.params, a.fx, a.map, a.prefab].filter(Boolean).map(id));
  for (const f of byGuid.values()) { inputs.add(id(f)); inputs.add(id(`${f}.meta`)); }
  const outs = [a.out, a.report].filter(Boolean).map(id);
  if (outs.some((o) => inputs.has(o))) throw new Error("--out/--report must not be an input file");
  if (outs.length === 2 && outs[0] === outs[1]) throw new Error("--out and --report must differ");
  const map = a.map ? JSON.parse(readFileSync(a.map, "utf8")) : {};
  let { json, rest } = readGlb(readFileSync(a.vrm));
  const vrm = vrmIndex(json);
  const poi = new PoiStyle({ json, vrm, byGuid, materials: readPoiMaterials(assetDirs), bindings: map.style });
  const particles = a.prefab ? importParticles({ prefab: a.prefab, byGuid, json }) : null;
  const { block, report, styleUsed } = importControls({ menu, params, fx, vrmJson: json, map, poi, particles });
  rest = withBin(rest, (bin) => {
    const r = poi.finish(bin, styleUsed);
    report.styleDropped = r.dropped;
    return r.bin;
  });
  if (particles) {
    if (particles.emitters.length) rest = withBin(rest, (bin) => finishParticles(json, bin, particles.emitters));
    report.particles = particles.report;
  }
  propagateTileStyle(json);
  report.styleLayers = [...styleUsed].sort();
  json.extras = { ...(json.extras ?? {}), bawthubControls: block };
  if (a.out) {
    writeFileSync(a.out, writeGlb(json, rest));
  }
  if (a.report) writeFileSync(a.report, JSON.stringify(report, null, 1));
  return { block, report };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = args(process.argv.slice(2));
  if (!a.menu || !a.params || !a.fx || !a.vrm) {
    console.error("usage: vrchat-controls.mjs --menu M.asset --params P.asset --fx FX.controller --vrm in.vrm [--assets dir[,dir]] [--map map.json] [--prefab Avatar.prefab] [--out out.vrm] [--report report.json]");
    process.exit(2);
  }
  const { report } = runImport(a);
  console.log(JSON.stringify({ total: report.total, counts: report.counts, reasonCounts: report.reasonCounts, menuProblems: report.menuProblems.length, notes: report.notes }, null, 1));
}
