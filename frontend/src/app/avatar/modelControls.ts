import type * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { styleOffKey } from "./styleLayers";

/** `userData` key: a piece's visibility in the menu's authored defaults. */
export const AUTHORED_VISIBLE = "bawthubAuthoredVisible";
/** `userData` key: the visibility a generic mesh edit last set (what the
 *  piece returns to when a menu control releases it). */
export const GENERIC_VISIBLE = "bawthubGenericVisible";

// ─── Model-defined controls (imported avatar menus) ─────────────────────────
// A model can carry a root glTF `extras.bawthubControls` block, written by
// frontend/scripts/vrchat-controls.mjs from the avatar's VRChat Expressions
// menu. It is BawtHub metadata, not part of VRM. The viewer holds one value
// per parameter; each parameter has a table of sampled values -> actions
// (show/hide a node, show/hide one material's primitives, set a morph, or
// set a value of one of the model's Style controls, for menu entries that
// drive shader-only looks such as a hair colour decal). The
// look is the baseline actions, then every parameter's entry for its value.
// Controls are menu rows that flip a parameter (toggle), pick one value of
// an int parameter (choice) or set several at once (preset). Unsupported
// menu entries are kept with reasons so the panel can say what's missing.

export type ControlAction =
  | { kind: "visible"; node: string; value: number }
  /** `coveredBy`: a hide (value 0) of skin under a garment node; it only
   *  applies while that node is drawn, so bare skin never shows a hole. */
  | { kind: "materialVisible"; node: string; material: string; value: number; coveredBy?: string }
  | { kind: "morph"; node: string; morph: string; value: number }
  | { kind: "style"; control: string; value: number }
  /** One channel of an imported particle emitter (`extras.bawthubParticles`),
   *  e.g. prop "startColor.max.0"; applied by the particle runtime. */
  | { kind: "particle"; emitter: string; prop: string; value: number };

export interface ControlParam {
  name: string;
  type: "bool" | "int" | "float";
  /** The FX default: the baseline layers are resolved against. */
  default: number;
  /** What a look with nothing saved starts at, when the model names a
   *  startup look that differs from the FX defaults. */
  startup?: number;
  /** What a look saved before the model had a menu shows for this param: set
   *  by the importer only for parts that are new to the model (the old file
   *  didn't have them), so those keep the old appearance. */
  legacy?: number;
}

export interface ModelControl {
  id: string;
  label: string;
  group: string[];
  status: "supported" | "partial" | "unsupported";
  kind?: "toggle" | "slider" | "preset";
  param?: string;
  value?: number;
  sets?: { param: string; value: number }[];
  reasons?: string[];
}

export interface ControlsSpec {
  version: 1;
  params: ControlParam[];
  baseline: ControlAction[];
  /** Rows per value; a row with `when` applies only while those other
   *  parameters hold those values (an FX layer that checks several). */
  effects: Record<string, EffectRow[]>;
  controls: ModelControl[];
}

export type ControlValues = Record<string, number>;

export interface EffectRow {
  at: number;
  when?: Record<string, number>;
  actions: ControlAction[];
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
function isStr(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

function readAction(a: unknown): ControlAction | null {
  if (!a || typeof a !== "object") return null;
  const r = a as Record<string, unknown>;
  if (!isNum(r.value)) return null;
  // A Style choice takes an option index (0..7); the Style layer clamps each
  // control to its own range, so only scene-graph values clamp to 0..1 here.
  if (r.kind === "style") return isStr(r.control) ? { kind: "style", control: r.control, value: Math.min(7, Math.max(0, r.value)) } : null;
  const value = Math.min(1, Math.max(0, r.value));
  if (r.kind === "particle") return isStr(r.emitter) && isStr(r.prop) ? { kind: "particle", emitter: r.emitter, prop: r.prop, value } : null;
  if (!isStr(r.node)) return null;
  if (r.kind === "visible") return { kind: "visible", node: r.node, value };
  if (r.kind === "materialVisible" && isStr(r.material)) {
    if (r.coveredBy !== undefined && !isStr(r.coveredBy)) return null;
    return { kind: "materialVisible", node: r.node, material: r.material, value, ...(isStr(r.coveredBy) ? { coveredBy: r.coveredBy } : {}) };
  }
  if (r.kind === "morph" && isStr(r.morph)) return { kind: "morph", node: r.node, morph: r.morph, value };
  return null;
}

function readActions(raw: unknown): ControlAction[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ControlAction[] = [];
  for (const a of raw) {
    const x = readAction(a);
    if (!x) return null;
    out.push(x);
  }
  return out;
}

/** Read and validate the block; anything malformed disables the feature for
 *  that model (the ordinary VRM look and panel) rather than half-applying it. */
export function readControlsSpec(json: unknown): ControlsSpec | null {
  const raw = (json as { extras?: { bawthubControls?: unknown } } | null)?.extras?.bawthubControls as Record<string, unknown> | undefined;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.params) || !Array.isArray(raw.controls) || !raw.effects || typeof raw.effects !== "object") return null;
  const params: ControlParam[] = [];
  for (const p of raw.params as Record<string, unknown>[]) {
    if (!p || !isStr(p.name) || !isNum(p.default) || (p.type !== "bool" && p.type !== "int" && p.type !== "float")) return null;
    params.push({ name: p.name, type: p.type, default: p.default });
  }
  const names = new Set(params.map((p) => p.name));
  if (names.size !== params.length) return null;
  // Every assignment must be valid; a partly-valid list is malformed, not shortened.
  const readSets = (raw: unknown): { param: string; value: number }[] | null => {
    if (!Array.isArray(raw)) return null;
    const out: { param: string; value: number }[] = [];
    for (const s of raw as Record<string, unknown>[]) {
      if (!s || !isStr(s.param) || !names.has(s.param) || !isNum(s.value)) return null;
      out.push({ param: s.param, value: s.value });
    }
    return out;
  };
  const baseline = readActions(raw.baseline ?? []);
  if (!baseline) return null;
  // Optional startup look: values a fresh look starts at. The FX defaults stay
  // the baseline, so which layer wins on a shared target doesn't change.
  if (raw.startup !== undefined) {
    const startup = readSets(raw.startup);
    if (!startup) return null;
    for (const s of startup) params.find((p) => p.name === s.param)!.startup = s.value;
  }
  if (raw.legacy !== undefined) {
    const legacy = readSets(raw.legacy);
    if (!legacy) return null;
    for (const s of legacy) params.find((p) => p.name === s.param)!.legacy = s.value;
  }
  // Null-prototype so a parameter named like an Object member ("constructor")
  // never resolves to an inherited value.
  const effects: ControlsSpec["effects"] = Object.create(null);
  for (const [name, tbl] of Object.entries(raw.effects as Record<string, unknown>)) {
    if (!names.has(name) || !Array.isArray(tbl) || tbl.length === 0) return null;
    const rows: EffectRow[] = [];
    for (const e of tbl as Record<string, unknown>[]) {
      const actions = e && isNum(e.at) ? readActions(e.actions) : null;
      if (!actions) return null;
      if (e.when === undefined) { rows.push({ at: e.at as number, actions }); continue; }
      if (!e.when || typeof e.when !== "object" || Array.isArray(e.when)) return null;
      const when: Record<string, number> = Object.create(null);
      for (const [n, v] of Object.entries(e.when as Record<string, unknown>)) {
        if (!names.has(n) || n === name || !isNum(v)) return null;
        when[n] = v;
      }
      if (!Object.keys(when).length) return null;
      rows.push({ at: e.at as number, when, actions });
    }
    effects[name] = rows.sort((a, b) => a.at - b.at);
  }
  const controls: ModelControl[] = [];
  const ids = new Set<string>();
  for (const c of raw.controls as Record<string, unknown>[]) {
    if (!c || !isStr(c.id) || ids.has(c.id) || typeof c.label !== "string" || !Array.isArray(c.group) || !c.group.every((g) => typeof g === "string")) return null;
    ids.add(c.id);
    const status = c.status === "supported" || c.status === "partial" ? c.status : "unsupported";
    const reasons = Array.isArray(c.reasons) ? c.reasons.filter(isStr) : undefined;
    const base: ModelControl = { id: c.id, label: c.label, group: c.group as string[], status, ...(reasons?.length ? { reasons } : {}) };
    if (status === "unsupported") { controls.push(base); continue; }
    if (c.kind === "preset") {
      const sets = readSets(c.sets);
      if (!sets?.length) return null;
      controls.push({ ...base, kind: "preset", sets });
    } else if ((c.kind === "toggle" || c.kind === "slider") && isStr(c.param) && names.has(c.param) && Object.hasOwn(effects, c.param) && isNum(c.value)) {
      const sets = c.sets === undefined ? [] : readSets(c.sets);
      if (!sets) return null;
      controls.push({ ...base, kind: c.kind, param: c.param, value: c.value, ...(sets.length ? { sets } : {}) });
    } else {
      return null;
    }
  }
  return { version: 1, params, baseline, effects, controls };
}

/** A saved look from before the model had a menu: marked so, or generic edits
 *  (a hidden mesh, a morph, a hidden material) without control values.
 *  All-true visibility is what discovery seeds, not an edit. */
export function isLegacyLook(
  m: { modelControls?: unknown; modelControlsBase?: string; materialVisibility?: Record<string, boolean> } | undefined,
  vis: Record<string, boolean> | undefined, morphs: Record<string, number> | undefined,
): boolean {
  if (m?.modelControlsBase) return m.modelControlsBase === "file";
  if (m?.modelControls !== undefined) return false;
  return Object.values(vis ?? {}).some((v) => v === false)
    || Object.keys(morphs ?? {}).length > 0
    || Object.values(m?.materialVisibility ?? {}).some((v) => v === false);
}

/** The look as loaded, with its menu base chosen (kept if it has one). Call
 *  only where a look loads, with the look's own saved edits. */
export function withControlsBase<M extends { modelControls?: unknown; modelControlsBase?: "file" | "startup"; materialVisibility?: Record<string, boolean> }>(
  m: M, vis: Record<string, boolean> | undefined, morphs: Record<string, number> | undefined,
): M {
  return m.modelControlsBase ? m : { ...m, modelControlsBase: isLegacyLook(m, vis, morphs) ? "file" : "startup" };
}

/** Saved values over the startup look (FX defaults where it names none);
 *  unknown names are dropped. */
export function resolveControlValues(spec: ControlsSpec, saved: ControlValues | undefined): ControlValues {
  const out: ControlValues = {};
  for (const p of spec.params) {
    const v = isNum(saved?.[p.name]) ? saved![p.name] : p.startup;
    out[p.name] = isNum(v) ? (p.type === "float" ? Math.min(1, Math.max(0, v)) : Math.round(v)) : p.default;
  }
  return out;
}

function actionKey(a: ControlAction): string {
  if (a.kind === "style") return `s|${a.control}`;
  if (a.kind === "particle") return `p|${a.emitter}|${a.prop}`;
  return a.kind === "morph" ? `m|${a.node}|${a.morph}` : a.kind === "materialVisible" ? `v|${a.node}|${a.material}` : `n|${a.node}`;
}

/** The parameter's actions at a value: exact sample for bool/int (unknown
 *  values fall back to the default's), linear between samples for floats. */
export function actionsAt(spec: ControlsSpec, param: ControlParam, value: number, values?: ControlValues): ControlAction[] {
  const all = Object.hasOwn(spec.effects, param.name) ? spec.effects[param.name] : undefined;
  if (!Array.isArray(all) || !all.length) return [];
  if (param.type !== "float" && values) {
    const cond = all.find((e) => e.when && e.at === value
      && Object.entries(e.when).every(([n, v]) => (values[n] ?? spec.params.find((p) => p.name === n)?.default) === v));
    if (cond) return cond.actions;
  }
  const tbl = all.filter((e) => !e.when);
  if (!tbl.length) return [];
  if (param.type !== "float") {
    return (tbl.find((e) => e.at === value) ?? tbl.find((e) => e.at === param.default) ?? { actions: [] }).actions;
  }
  if (value <= tbl[0].at) return tbl[0].actions;
  for (let i = 1; i < tbl.length; i++) {
    const hi = tbl[i];
    if (value > hi.at) continue;
    const lo = tbl[i - 1];
    const f = hi.at === lo.at ? 1 : (value - lo.at) / (hi.at - lo.at);
    const loBy = new Map(lo.actions.map((a) => [actionKey(a), a]));
    return hi.actions.map((a) => {
      const b = loBy.get(actionKey(a));
      if (!b || (a.kind !== "morph" && a.kind !== "style")) return f < 0.5 && b ? b : a;
      return { ...a, value: b.value + (a.value - b.value) * f };
    });
  }
  return tbl[tbl.length - 1].actions;
}

/** Same effect: value and, for a covered skin hide, its covering garment. */
function sameAction(x: ControlAction | undefined, y: ControlAction): boolean {
  if (!x || x.value !== y.value) return false;
  const cx = x.kind === "materialVisible" ? x.coveredBy : undefined;
  const cy = y.kind === "materialVisible" ? y.coveredBy : undefined;
  return cx === cy;
}

/** Final action per target for the given values. */
export function computeActions(spec: ControlsSpec, values: ControlValues): Map<string, ControlAction> {
  const out = new Map<string, ControlAction>();
  for (const a of spec.baseline) out.set(actionKey(a), a);
  // The all-defaults state first, then each parameter's departures from its
  // own default. A parameter sitting at its default then can't overwrite what
  // another parameter changed on a shared target (FX layers only write while
  // their state differs); two changed parameters on one target: later wins.
  const defaults = new Map<string, Map<string, ControlAction>>();
  for (const p of spec.params) {
    const d = new Map(actionsAt(spec, p, p.default, values).map((a) => [actionKey(a), a]));
    defaults.set(p.name, d);
    for (const [k, a] of d) out.set(k, a);
  }
  for (const p of spec.params) {
    const v = values[p.name] ?? p.default;
    if (v === p.default) continue;
    const d = defaults.get(p.name)!;
    for (const a of actionsAt(spec, p, v, values)) {
      const k = actionKey(a);
      if (!sameAction(d.get(k), a)) out.set(k, a);
    }
  }
  return out;
}

/** Parameters the user explicitly set: the keys saved for a known param. */
export function explicitParams(spec: ControlsSpec, saved: ControlValues | undefined): Set<string> {
  return new Set(spec.params.filter((p) => saved && isNum(saved[p.name])).map((p) => p.name));
}

/** What the runtime claims: anything the values change from the model's
 *  all-defaults state, plus every target of an explicitly set parameter
 *  (an explicit choice wins even when it equals the authored default).
 *  An untouched default claims nothing, so a look saved before the model
 *  had controls (mesh/morph edits) stays as saved. */
export function changedActions(spec: ControlsSpec, values: ControlValues, explicit: Set<string> = new Set()): Map<string, ControlAction> {
  const all = computeActions(spec, values);
  const base = computeActions(spec, resolveControlValues(spec, undefined));
  const out = new Map<string, ControlAction>();
  for (const [k, a] of all) if (!sameAction(base.get(k), a)) out.set(k, a);
  for (const p of spec.params) {
    if (!explicit.has(p.name)) continue;
    for (const a of actionsAt(spec, p, values[p.name] ?? p.default, values)) {
      const k = actionKey(a);
      const final = all.get(k);
      if (final) out.set(k, final);
    }
  }
  return out;
}

/** Saved values after using a control: only explicitly set params are kept,
 *  plus what this control sets. `shown` is what the rows display (inherited
 *  look for untouched params) and decides which way a toggle flips. Toggles
 *  flip between their value and 0, as VRChat does; presets and a toggle's own
 *  drivers set their fixed values. */
export function applyControl(
  spec: ControlsSpec, values: ControlValues | undefined, control: ModelControl, sliderValue?: number,
  shown: ControlValues = resolveControlValues(spec, values),
): ControlValues {
  const next: ControlValues = {};
  for (const p of explicitParams(spec, values)) next[p] = values![p];
  if (control.kind === "slider" && control.param) {
    next[control.param] = Math.min(1, Math.max(0, sliderValue ?? 0));
    return next;
  }
  if (control.kind === "toggle" && control.param && control.value !== undefined) {
    const on = isControlOn(spec, shown, control);
    next[control.param] = on ? 0 : control.value;
    if (on) return next;
  }
  for (const s of control.sets ?? []) next[s.param] = s.value;
  return next;
}

/** Style control values the menu sets: they override the saved Style values,
 *  and the Style list hides those controls since the menu row owns them. */
export function styleValuesFromControls(spec: ControlsSpec | null, values: ControlValues | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!spec) return out;
  for (const a of computeActions(spec, resolveControlValues(spec, values)).values()) {
    if (a.kind === "style") out[a.control] = a.value;
  }
  return out;
}

/** A saved Style value as it renders: a switched-off slider counts as 0. */
function savedStyleValue(style: Record<string, number> | undefined, id: string): number | undefined {
  if (!style) return undefined;
  if (style[styleOffKey(id)] === 1) return 0;
  return isNum(style[id]) ? style[id] : undefined;
}

/** Menu params the user never set, read back from the look that renders
 *  (a look saved before the model had a menu). Only params whose actions are
 *  all Style, and only when saved Style sets something they drive; the value
 *  is the one whose actions differ least from the rendered Style values
 *  (sample points, plus the points between samples a slider passes through;
 *  a child control whose `parents` entry renders off doesn't count).
 *  Ties prefer the default (left out), then a value a menu control sets so
 *  its row reads as selected. Display only: never fed back into rendering. */
export function styleInheritedControls(
  spec: ControlsSpec | null, saved: ControlValues | undefined, style: Record<string, number> | undefined,
  parents: Record<string, string> = {},
  fileBase = false,
): ControlValues {
  const out: ControlValues = {};
  if (!spec || !style) return out;
  const look = menuStyleValues(spec, saved, style, fileBase) ?? {};
  const shown = (id: string) => (look[styleOffKey(id)] === 1 ? 0 : look[id]);
  // A child of a parent that renders off shows nothing, so its value can't tell options apart.
  const inactive = (id: string) => Object.hasOwn(parents, id) && shown(parents[id]) === 0;
  const explicit = explicitParams(spec, saved);
  const values = resolveControlValues(spec, saved);
  for (const p of spec.params) {
    if (explicit.has(p.name)) continue;
    const tbl = Object.hasOwn(spec.effects, p.name) ? spec.effects[p.name].filter((e) => !e.when) : [];
    if (!tbl.length || !tbl.every((e) => e.actions.every((a) => a.kind === "style"))) continue;
    if (!tbl.some((e) => e.actions.some((a) => a.kind === "style" && savedStyleValue(style, a.control) !== undefined))) continue;
    const candidates = new Set(tbl.map((e) => e.at));
    if (p.type === "float") {
      for (let i = 1; i < tbl.length; i++) {
        const lo = tbl[i - 1], hi = tbl[i];
        for (const x of hi.actions) {
          const y = lo.actions.find((b) => b.kind === "style" && x.kind === "style" && b.control === x.control);
          if (!y || x.kind !== "style" || y.kind !== "style" || x.value === y.value) continue;
          const v = shown(x.control);
          const t = isNum(v) ? (v - y.value) / (x.value - y.value) : NaN;
          if (t > 0 && t < 1) candidates.add(Math.round((lo.at + t * (hi.at - lo.at)) * 1e4) / 1e4);
        }
      }
    }
    // Differences on controls Style saved count first, then on filled-in defaults.
    const misses = (at: number): [number, number] => {
      let onSaved = 0, onDefaults = 0;
      for (const a of actionsAt(spec, p, at, values)) {
        if (a.kind !== "style" || inactive(a.control) || Math.abs((shown(a.control) ?? NaN) - a.value) <= 1e-3) continue;
        if (savedStyleValue(style, a.control) !== undefined) onSaved++; else onDefaults++;
      }
      return [onSaved, onDefaults];
    };
    const fewer = (a: [number, number], b: [number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
    const same = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];
    const used = new Set(spec.controls.filter((c) => c.param === p.name && c.value !== undefined).map((c) => c.value));
    // Unsaved params resolve to the startup look: report only a value that
    // differs from it (the FX default, zero included, is a candidate).
    const start = p.startup ?? p.default;
    candidates.add(p.default);
    let best = { at: start, miss: misses(start), used: true };
    for (const at of candidates) {
      if (at === start) continue;
      const m = misses(at);
      const u = used.has(at);
      if (fewer(m, best.miss) || (same(m, best.miss) && best.at !== start && u && !best.used)) best = { at, miss: m, used: u };
    }
    // On a legacy look the scene can't show Style, so the effective Style
    // decides even when it lands on the startup value.
    if (best.at !== start || fileBase) out[p.name] = best.at;
  }
  return out;
}

/** Style values that render with a menu: saved Style, with the menu on top
 *  only where it applies. An explicit menu choice wins for the Style controls
 *  it drives (clearing a conflicting off switch in the result only); an
 *  untouched menu param never overrides a saved Style value, and fills in
 *  only controls Style never saved. Nothing saved is rewritten, so clearing
 *  the menu brings the saved look back as it was. */
export function menuStyleValues(
  spec: ControlsSpec | null, saved: ControlValues | undefined, style: Record<string, number> | undefined,
  fileBase = false,
): Record<string, number> | undefined {
  if (!spec) return style;
  const explicit = explicitParams(spec, saved);
  const values = resolveControlValues(spec, saved);
  // A legacy look: parts new to the model take their `legacy` value unless set.
  if (fileBase) for (const p of spec.params) if (isNum(p.legacy) && !explicit.has(p.name)) values[p.name] = p.legacy;
  const claimed = new Set<string>();
  for (const p of spec.params) {
    if (!explicit.has(p.name)) continue;
    for (const a of actionsAt(spec, p, values[p.name], values)) if (a.kind === "style") claimed.add(a.control);
  }
  const out: Record<string, number> = { ...(style ?? {}) };
  let changed = false;
  for (const a of computeActions(spec, values).values()) {
    if (a.kind !== "style") continue;
    if (claimed.has(a.control)) {
      delete out[styleOffKey(a.control)];
    } else if (savedStyleValue(style, a.control) !== undefined) {
      continue;
    }
    out[a.control] = a.value;
    changed = true;
  }
  return changed ? out : style;
}

/** Style control ids any menu parameter drives. */
export function styleControlsDriven(spec: ControlsSpec | null): Set<string> {
  const out = new Set<string>();
  if (!spec) return out;
  for (const a of spec.baseline) if (a.kind === "style") out.add(a.control);
  for (const tbl of Object.values(spec.effects)) for (const e of tbl) for (const a of e.actions) if (a.kind === "style") out.add(a.control);
  return out;
}

/** A piece whose menu toggle does more than show it: the toggle's plain
 *  (unconditional) rows show/hide exactly this one node and also set morphs
 *  (shoes that reshape the foot). Hiding such a piece on its own leaves the
 *  morphs behind, so the Toggles row for it becomes the menu toggle. */
export interface MeshLinkedToggle {
  node: string;
  param: string;
  control: ModelControl;
  /** Param value that shows / hides the node. */
  on: number;
  off: number;
}

export function meshLinkedToggles(spec: ControlsSpec | null | undefined): Map<string, MeshLinkedToggle> {
  const out = new Map<string, MeshLinkedToggle>();
  if (!spec) return out;
  // Nodes any other param (or a conditional row) shows/hides can't be owned by one toggle.
  const drivers = new Map<string, Set<string>>();
  for (const [p, rows] of Object.entries(spec.effects)) for (const r of rows) for (const a of r.actions) {
    if (a.kind !== "visible") continue;
    if (!drivers.has(a.node)) drivers.set(a.node, new Set());
    drivers.get(a.node)!.add(r.when ? `${p}|when` : p);
  }
  for (const control of spec.controls) {
    if (control.kind !== "toggle" || control.status === "unsupported" || !control.param || control.value === undefined) continue;
    const param = spec.params.find((p) => p.name === control.param);
    if (!param || param.type !== "bool") continue;
    const rows = (Object.hasOwn(spec.effects, param.name) ? spec.effects[param.name] : []).filter((r) => !r.when);
    const onRow = rows.find((r) => r.at === control.value);
    const offRow = rows.find((r) => r.at === 0);
    if (!onRow || !offRow || control.value === 0) continue;
    const vis = (r: EffectRow) => r.actions.filter((a): a is Extract<ControlAction, { kind: "visible" }> => a.kind === "visible");
    const von = vis(onRow), voff = vis(offRow);
    if (von.length !== 1 || voff.length !== 1 || von[0].node !== voff[0].node || von[0].value < 0.5 || voff[0].value >= 0.5) continue;
    const node = von[0].node;
    if (drivers.get(node)?.size !== 1) continue;
    const morphOff = new Map(offRow.actions.filter((a) => a.kind === "morph").map((a) => [actionKey(a), a.value]));
    const reshapes = onRow.actions.some((a) => a.kind === "morph" && morphOff.has(actionKey(a)) && morphOff.get(actionKey(a)) !== a.value);
    if (!reshapes || out.has(node)) continue;
    out.set(node, { node, param: param.name, control, on: control.value, off: 0 });
  }
  return out;
}

/** Saved values with each linked toggle switched off while its piece is
 *  hidden as a mesh (the Toggles row, or a look saved hiding it), so the
 *  hide also takes its morphs off; one switch, flat feet. */
export function withMeshLinkedValues(
  spec: ControlsSpec | null | undefined, saved: ControlValues | undefined, meshVisibility: Record<string, boolean> | undefined,
): ControlValues | undefined {
  const linked = meshLinkedToggles(spec);
  let out = saved;
  for (const l of linked.values()) {
    if (meshVisibility?.[l.node] !== false || out?.[l.param] === l.off) continue;
    out = { ...(out ?? {}), [l.param]: l.off };
  }
  return out;
}

/** Whether a linked piece's Toggles row reads on: the piece is shown and the
 *  toggle's effective value (saved, else inherited, else startup) shows it. */
export function meshLinkedRowOn(
  spec: ControlsSpec, link: MeshLinkedToggle, saved: ControlValues | undefined,
  inherited: ControlValues | undefined, meshVisible: boolean | undefined,
): boolean {
  if (meshVisible === false) return false;
  return resolveControlValues(spec, { ...inherited, ...saved })[link.param] !== link.off;
}

/** Saved values after switching a linked row: always an explicit value, so the
 *  toggle keeps its morph claim (a generic shape override can't half-flatten
 *  the foot under the shoe) and an inherited off can't win over the switch. */
export function withMeshLinkedSwitch(link: MeshLinkedToggle, saved: ControlValues | undefined, on: boolean): ControlValues {
  return { ...(saved ?? {}), [link.param]: on ? link.on : link.off };
}

export function isControlOn(spec: ControlsSpec, values: ControlValues, control: ModelControl): boolean {
  if (!control.param || control.value === undefined) return false;
  const p = spec.params.find((x) => x.name === control.param);
  const v = values[control.param] ?? p?.default ?? 0;
  return p?.type === "bool" ? v !== 0 : v === control.value;
}

export interface ControlRow {
  kind: "toggle" | "slider" | "choice" | "preset";
  /** Toggle/slider/preset: the control; choice: its options */
  controls: ModelControl[];
  label: string;
  param?: string;
}

export interface ControlGroup {
  name: string;
  rows: ControlRow[];
}

const BARE_STATE_LABEL = /^(on|off|enabled?|toggle|active|show)$/i;

/** Row text for a control: imported menus often name a toggle just "ON"
 *  inside a submenu, so show the submenu's name instead. Display only. */
export function controlDisplayLabel(c: Pick<ModelControl, "label" | "group">): string {
  const parent = c.group[c.group.length - 1]?.trim();
  return BARE_STATE_LABEL.test(c.label.trim()) && parent ? parent : c.label;
}

/** Panel layout: one group per submenu path; toggles that write different
 *  values to one int parameter within a group become one choice row. */
export function controlGroups(spec: ControlsSpec): ControlGroup[] {
  const groups = new Map<string, ModelControl[]>();
  for (const c of spec.controls) {
    if (c.status === "unsupported") continue;
    const name = c.group.join(" / ") || "Menu";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(c);
  }
  const intParams = new Set(spec.params.filter((p) => p.type === "int").map((p) => p.name));
  const out: ControlGroup[] = [];
  for (const [name, cs] of groups) {
    const rows: ControlRow[] = [];
    const byParam = new Map<string, ModelControl[]>();
    for (const c of cs) if (c.kind === "toggle" && c.param && intParams.has(c.param)) {
      if (!byParam.has(c.param)) byParam.set(c.param, []);
      byParam.get(c.param)!.push(c);
    }
    const done = new Set<string>();
    for (const c of cs) {
      const same = c.param ? byParam.get(c.param) : undefined;
      if (same && same.length > 1) {
        if (done.has(c.param!)) continue;
        done.add(c.param!);
        rows.push({ kind: "choice", controls: same, label: c.param!, param: c.param });
      } else {
        rows.push({ kind: c.kind as ControlRow["kind"], controls: [c], label: c.label, param: c.param });
      }
    }
    out.push({ name, rows });
  }
  return out;
}

// ─── Runtime ────────────────────────────────────────────────────────────────

interface NodeTargets {
  root: THREE.Object3D;
  meshes: THREE.Mesh[];
}

export interface ControlsRuntime {
  /** `resync`: the caller just rewrote targets (generic mesh/morph edits);
   *  take those as the state to return to when a control releases them. */
  apply(values: ControlValues, opts?: { resync?: boolean; explicit?: Set<string>; fileBase?: boolean }): void;
  /** Value each bool/int param not in `explicit` currently shows on the
   *  scene (the inherited look), when it matches one of its states. */
  /** `fileBase`: a legacy look on the file's state; unset params report
   *  against the FX defaults rather than the startup look. */
  observe(explicit: Set<string>, fileBase?: boolean): ControlValues;
  dispose(): void;
}

/** Bind the spec to the loaded scene. Targets the VRM doesn't have are
 *  skipped; every touched value is restored on dispose or when no action
 *  claims it any more. */
export function installModelControls(
  parser: GLTFParser, scene: THREE.Object3D, spec: ControlsSpec, opts?: { applyStartup?: boolean },
): ControlsRuntime {
  const nodeIndex = new Map<string, number>();
  (parser.json.nodes ?? []).forEach((n: { name?: string }, i: number) => { if (n.name && !nodeIndex.has(n.name)) nodeIndex.set(n.name, i); });
  const byNodeIndex = new Map<number, THREE.Object3D>();
  scene.traverse((o) => {
    const a = parser.associations.get(o);
    if (a && a.nodes !== undefined && !byNodeIndex.has(a.nodes)) byNodeIndex.set(a.nodes, o);
  });
  const nodes = new Map<string, NodeTargets>();
  const target = (name: string): NodeTargets | undefined => {
    if (nodes.has(name)) return nodes.get(name);
    // "#<n>" addresses glTF node n directly: the importer's key for a node
    // whose name another node shares (a flame under each hand).
    const idx = /^#\d+$/.test(name) ? Number(name.slice(1)) : nodeIndex.get(name);
    const root = idx === undefined ? undefined : byNodeIndex.get(idx);
    if (!root) return undefined;
    // The node's own primitives: itself, or child meshes that are not
    // separate glTF nodes.
    const meshes: THREE.Mesh[] = [];
    if ((root as THREE.Mesh).isMesh) meshes.push(root as THREE.Mesh);
    for (const ch of root.children) {
      const a = parser.associations.get(ch);
      if ((ch as THREE.Mesh).isMesh && (!a || a.nodes === undefined || a.nodes === idx)) meshes.push(ch as THREE.Mesh);
    }
    const t = { root, meshes };
    nodes.set(name, t);
    return t;
  };

  // Snapshot = the state a released target returns to; `wrote`/`w` = what the
  // runtime last set, so a resync only adopts values a generic edit changed.
  const origVisible = new Map<THREE.Object3D, boolean>();
  const wroteVisible = new Map<THREE.Object3D, boolean>();
  const origMorph = new Map<string, { mesh: THREE.Mesh; i: number; v: number; w: number }[]>();
  const touched = new Set<string>();
  let disposed = false;

  const setVisible = (o: THREE.Object3D, v: boolean) => {
    if (!origVisible.has(o)) origVisible.set(o, o.visible);
    o.visible = v;
    wroteVisible.set(o, v);
  };
  /** Whether a garment is on screen: its node chain is visible and at least
   *  one of its pieces draws a visible material. */
  const drawn = (t: NodeTargets): boolean => {
    for (let o: THREE.Object3D | null = t.root; o && o !== scene; o = o.parent) if (!o.visible) return false;
    if (!t.meshes.length) return true;
    return t.meshes.some((m) => {
      if (!m.visible) return false;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      return mats.some((x) => x && x.visible !== false);
    });
  };
  const morphSlots = (key: string, t: NodeTargets, morph: string) => {
    if (!origMorph.has(key)) {
      const slots: { mesh: THREE.Mesh; i: number; v: number; w: number }[] = [];
      for (const m of t.meshes) {
        const i = m.morphTargetDictionary?.[morph];
        if (i !== undefined && m.morphTargetInfluences) slots.push({ mesh: m, i, v: m.morphTargetInfluences[i], w: m.morphTargetInfluences[i] });
      }
      origMorph.set(key, slots);
    }
    return origMorph.get(key)!;
  };
  const restoreKey = (key: string) => {
    const slots = origMorph.get(key);
    if (slots) for (const s of slots) s.mesh.morphTargetInfluences![s.i] = s.v;
  };

  // The authored defaults are the model's own state. An export can carry every
  // outfit switched on (VRChat hides them through its FX defaults), so put the
  // scene in the all-defaults look once, before any snapshot. Only targets
  // still in the file's state are set (glTF can't hide anything; morphs start
  // at the mesh's `weights`), so a generic saved edit applied earlier stays.
  // Dispose returns the file's state.
  const fileVisible = new Map<THREE.Object3D, boolean>();
  const fileMorph: { mesh: THREE.Mesh; i: number; v: number }[] = [];
  const setDefaultVisible = (o: THREE.Object3D, v: boolean) => {
    // What clearing a generic mesh hide returns to (applyMeshVisibilityWrites).
    o.userData[AUTHORED_VISIBLE] = v;
    if (!o.visible && !fileVisible.has(o)) return; // hidden by an edit, not the file
    if (o.visible === v) return;
    if (!fileVisible.has(o)) fileVisible.set(o, o.visible);
    o.visible = v;
  };
  const fileWeight = (m: THREE.Mesh, i: number): number => {
    const a = parser.associations.get(m);
    const w = a?.meshes !== undefined ? parser.json.meshes?.[a.meshes]?.weights : undefined;
    return Array.isArray(w) && typeof w[i] === "number" ? w[i] : 0;
  };
  // A look saved before the model had controls (generic edits, no control
  // values) was made on the file's state; it stays on that, as before.
  // A legacy look stays on the file's state, except parts the importer marks
  // as new to the model, which take their `legacy` value.
  const legacyActions = (): ControlAction[] => {
    const vals = resolveControlValues(spec, undefined);
    for (const p of spec.params) if (isNum(p.legacy)) vals[p.name] = p.legacy;
    return spec.params.filter((p) => isNum(p.legacy)).flatMap((p) => actionsAt(spec, p, p.legacy!, vals));
  };
  const startup = opts?.applyStartup === false ? legacyActions() : computeActions(spec, resolveControlValues(spec, undefined)).values();
  for (const a of startup) {
    if (a.kind === "style" || a.kind === "particle") continue;
    if (a.kind === "materialVisible" && a.coveredBy && a.value < 0.5) continue; // apply() decides these
    const t = target(a.node);
    if (!t) continue;
    if (a.kind === "visible") setDefaultVisible(t.root, a.value >= 0.5);
    else if (a.kind === "materialVisible") {
      for (const m of t.meshes) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        if (mats.some((x) => x?.name === a.material)) setDefaultVisible(m, a.value >= 0.5);
      }
    } else {
      for (const m of t.meshes) {
        const i = m.morphTargetDictionary?.[a.morph];
        if (i === undefined || !m.morphTargetInfluences) continue;
        if (Math.abs(m.morphTargetInfluences[i] - fileWeight(m, i)) > 1e-4) continue; // edited
        if (m.morphTargetInfluences[i] === a.value) continue;
        fileMorph.push({ mesh: m, i, v: m.morphTargetInfluences[i] });
        m.morphTargetInfluences[i] = a.value;
      }
    }
  }

  return {
    apply(values, opts) {
      if (disposed) return;
      const actions = changedActions(spec, values, opts?.explicit);
      if (opts?.resync) {
        // Adopt only what a generic edit changed since the runtime wrote it;
        // the runtime's own value must never become the release state, or
        // switching back to the default outfit would be inert.
        // A generic write marks the piece, so one that lands after a claim
        // (a saved look's hides apply after install) is adopted even when it
        // matches the claim's value.
        for (const o of [...origVisible.keys()]) {
          const generic = o.userData[GENERIC_VISIBLE];
          if (typeof generic === "boolean") origVisible.set(o, generic);
          else if (o.visible !== wroteVisible.get(o)) origVisible.set(o, o.visible);
        }
        scene.traverse((o) => { delete o.userData[GENERIC_VISIBLE]; });
        for (const slots of origMorph.values()) for (const s of slots) {
          const cur = s.mesh.morphTargetInfluences![s.i];
          if (cur !== s.w) s.v = cur;
        }
      }
      const visibleNow = new Set<THREE.Object3D>();
      // Covered skin hides come from the whole look, not only what changed:
      // whether the garment is drawn can change without a menu edit.
      const lookValues = { ...values };
      if (opts?.fileBase) for (const p of spec.params) if (isNum(p.legacy) && !opts.explicit?.has(p.name)) lookValues[p.name] = p.legacy;
      const covered = [...computeActions(spec, lookValues).values()].filter(
        (a): a is Extract<ControlAction, { kind: "materialVisible" }> => a.kind === "materialVisible" && !!a.coveredBy && a.value < 0.5);
      for (const [key, a] of actions) {
        if (a.kind === "materialVisible" && a.coveredBy && a.value < 0.5) continue;
        if (a.kind === "style" || a.kind === "particle") continue; // applied through the Style layers / particle runtime
        const t = target(a.node);
        if (!t) continue;
        if (a.kind === "visible") {
          setVisible(t.root, a.value >= 0.5);
          visibleNow.add(t.root);
        } else if (a.kind === "materialVisible") {
          for (const m of t.meshes) {
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            if (mats.some((x) => x?.name === a.material)) { setVisible(m, a.value >= 0.5); visibleNow.add(m); }
          }
        } else {
          for (const s of morphSlots(key, t, a.morph)) { s.mesh.morphTargetInfluences![s.i] = a.value; s.w = a.value; }
          touched.add(key);
        }
      }
      // Anything no action claims any more goes back to the model's own state
      // first, so a stale garment claim can't decide coverage below.
      // Released snapshots are dropped so later generic edits stay put.
      for (const [o, v] of [...origVisible]) if (!visibleNow.has(o)) { o.visible = v; origVisible.delete(o); wroteVisible.delete(o); }
      // Skin hides under a garment apply only while the garment is actually
      // drawn (after this pass and generic edits); otherwise the skin keeps
      // its own state.
      for (const a of covered) {
        const t = target(a.node);
        const cover = target(a.coveredBy!);
        if (!t) continue;
        if (!cover || !drawn(cover)) {
          // Uncovered: the skin keeps its own state, which is the file's
          // when only the startup defaults hid it (e.g. an unconditional hide
          // the default row installed).
          for (const m of t.meshes) {
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            if (!mats.some((x) => x?.name === a.material) || visibleNow.has(m)) continue;
            if (fileVisible.has(m) && !m.visible && m.userData[AUTHORED_VISIBLE] === false && fileVisible.get(m)) { setVisible(m, true); visibleNow.add(m); }
          }
          continue;
        }
        for (const m of t.meshes) {
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          if (mats.some((x) => x?.name === a.material)) { setVisible(m, false); visibleNow.add(m); }
        }
      }
      for (const key of [...touched]) if (!actions.has(key)) { restoreKey(key); touched.delete(key); origMorph.delete(key); }
    },
    observe(explicit, fileBase) {
      const out: ControlValues = {};
      if (disposed) return out;
      // Does the scene show this action's state? Unknown targets don't count against it.
      const shows = (a: ControlAction): boolean => {
        if (a.kind === "style" || a.kind === "particle") return true; // not scene-graph state
        const t = target(a.node);
        if (!t) return true;
        if (a.kind === "visible") return t.root.visible === a.value >= 0.5;
        if (a.kind === "materialVisible") {
          return t.meshes.every((m) => {
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            return !mats.some((x) => x?.name === a.material) || m.visible === a.value >= 0.5;
          });
        }
        return t.meshes.every((m) => {
          const i = m.morphTargetDictionary?.[a.morph];
          return i === undefined || !m.morphTargetInfluences || Math.abs(m.morphTargetInfluences[i] - a.value) < 0.01;
        });
      };
      for (const p of spec.params) {
        if (explicit.has(p.name) || p.type === "float") continue;
        const tbl = Object.hasOwn(spec.effects, p.name) ? spec.effects[p.name].filter((e) => !e.when) : undefined;
        if (!Array.isArray(tbl) || !tbl.length) continue;
        // Unsaved params resolve to the startup look, so that's the "nothing to
        // report" value; a scene still showing the FX default reports it.
        const start = p.startup ?? p.default;
        if (fileBase) {
          // On the file's state the startup look was never applied: report what
          // the scene shows, else the FX default, never the startup value.
          const hit = (isNum(p.legacy) ? tbl.find((e) => e.at === p.legacy && e.actions.every(shows)) : undefined)
            ?? tbl.find((e) => e.at === p.default && e.actions.every(shows))
            ?? tbl.find((e) => e.actions.length > 0 && e.actions.every(shows));
          const v = hit ? hit.at : p.default;
          if (v !== start) out[p.name] = v;
          continue;
        }
        const cur = tbl.find((e) => e.at === start);
        if (cur && cur.actions.every(shows)) continue; // showing what it resolves to
        const def = start !== p.default ? tbl.find((e) => e.at === p.default && e.actions.length > 0 && e.actions.every(shows)) : undefined;
        const hit = def ?? tbl.find((e) => e.at !== start && e.actions.length > 0 && e.actions.every(shows));
        if (hit) out[p.name] = hit.at;
      }
      return out;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const [o, v] of origVisible) o.visible = v;
      for (const key of origMorph.keys()) restoreKey(key);
      for (const [o, v] of fileVisible) o.visible = v;
      scene.traverse((o) => { delete o.userData[AUTHORED_VISIBLE]; delete o.userData[GENERIC_VISIBLE]; });
      for (let k = fileMorph.length - 1; k >= 0; k--) fileMorph[k].mesh.morphTargetInfluences![fileMorph[k].i] = fileMorph[k].v;
    },
  };
}
