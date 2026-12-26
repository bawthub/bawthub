/**
 * TASK-3983: one model's saved avatar settings, shared by the viewer and the
 * server. A save carries only what changed, and the server applies it to the
 * row as it is now, so two open pages keep each other's edits.
 *
 * To add a setting inside `sceneSettings` or `materialOverrides`, add it to
 * their type and defaults; a new column also goes in `AvatarSettingsFields`
 * and `FIELD_CHECKS`.
 */
export interface MaterialOverrides {
  /** Per-material visibility: key = "meshName::materialName" → false = hidden */
  materialVisibility: Record<string, boolean>;
  /** Per-material color tint: key = "meshName::materialName" → hex color */
  colorTints: Record<string, string>;
  /** Global shininess override */
  shininess: number;
  /** Model-declared style control values by id (0..1); missing = model default */
  styleControls?: Record<string, number>;
  /** Imported menu parameter values by name; missing = model default */
  modelControls?: Record<string, number>;
  /** What the menu builds on: "startup" (the menu's startup look) or "file"
   *  (a look from before the model had a menu, on the file's state). Chosen
   *  when a look loads and saved with it; missing = inferred on load. */
  modelControlsBase?: "file" | "startup";
}

export interface AvatarSettingsFields {
  meshVisibility: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  materialOverrides: MaterialOverrides;
  sceneSettings: object;
  armSpaceOffset: number;
  activePresetId: string | null;
}

/** Fields that hold many settings each, saved one inner setting at a time. */
export const MERGED_FIELDS = ["meshVisibility", "morphOverrides", "materialOverrides", "sceneSettings"] as const;
type MergedField = (typeof MERGED_FIELDS)[number];

/** What a save sends: whole fields, plus a patch for each partly changed one.
 *  In a patch a null removes the setting and `$byId` changes list items. */
export type AvatarSettingsChange = Partial<AvatarSettingsFields> & { merge?: Partial<Record<MergedField, Patch>> };

export type Patch = { [key: string]: unknown };

export const DEFAULT_MATERIAL_OVERRIDES: MaterialOverrides = {
  materialVisibility: {},
  colorTints: {},
  shininess: 30,
};

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A list whose items each have an id, saved item by item. */
const isIdList = (v: unknown): v is { id: string }[] =>
  Array.isArray(v) && v.every((item) => isObject(item) && typeof item.id === "string");

const byId = (list: { id: string }[]) => Object.fromEntries(list.map((item) => [item.id, item]));

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]));
}

/** The patch that turns `base` into `next`, or undefined when nothing changed. */
export function diff(base: unknown, next: unknown): unknown {
  if (same(base, next)) return undefined;
  if (isIdList(base) && isIdList(next)) {
    const was = byId(base), now = byId(next);
    const items: Patch = {};
    for (const id of Object.keys(was)) if (!(id in now)) items[id] = null;
    for (const id of Object.keys(now)) if (!same(was[id], now[id])) items[id] = now[id];
    return { $byId: items };
  }
  if (!isObject(base) || !isObject(next)) return next;
  const patch: Patch = {};
  for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
    if (next[key] === undefined) {
      if (base[key] !== undefined) patch[key] = null;
      continue;
    }
    const change = diff(base[key], next[key]);
    if (change !== undefined) patch[key] = change;
  }
  return patch;
}

export function applyPatch(target: unknown, patch: unknown): unknown {
  if (!isObject(patch)) return patch;
  if (isObject(patch.$byId)) {
    const items = patch.$byId;
    const list = isIdList(target) ? target : [];
    const known = new Set(list.map((item) => item.id));
    return [
      ...list.flatMap((item) => (!(item.id in items) ? [item] : items[item.id] === null ? [] : [items[item.id]])),
      ...Object.keys(items).filter((id) => !known.has(id) && items[id] !== null).map((id) => items[id]),
    ];
  }
  const out: Record<string, unknown> = isObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = applyPatch(out[key], value);
  }
  return out;
}

/** What to save after the settings went from `base` to `next`; null when nothing
 *  changed. `wholeLook` replaces the saved look instead of changing it. */
export function settingsChange(base: AvatarSettingsFields, next: AvatarSettingsFields, wholeLook = false): AvatarSettingsChange | null {
  const change: AvatarSettingsChange = {};
  if (next.armSpaceOffset !== base.armSpaceOffset) change.armSpaceOffset = next.armSpaceOffset;
  if (next.activePresetId !== base.activePresetId) change.activePresetId = next.activePresetId;
  // The look is now this preset: replace all of it, including an edit another
  // page made to the look before.
  const { meshVisibility, morphOverrides, materialOverrides } = next;
  if (wholeLook || change.activePresetId) Object.assign(change, { meshVisibility, morphOverrides, materialOverrides });
  const merge: NonNullable<AvatarSettingsChange["merge"]> = {};
  for (const field of MERGED_FIELDS) {
    if (change[field]) continue;
    const patch = diff(base[field], next[field]);
    if (patch !== undefined) merge[field] = patch as Patch;
  }
  // A look with no menu base saved gets one guessed from its other edits on the
  // next load, so any look edit carries the base this page used.
  const menuBase = materialOverrides.modelControlsBase;
  if (menuBase && (merge.meshVisibility || merge.morphOverrides || merge.materialOverrides)) {
    merge.materialOverrides = { ...merge.materialOverrides, modelControlsBase: menuBase };
  }
  if (Object.keys(merge).length) change.merge = merge;
  return Object.keys(change).length ? change : null;
}

/** The changed columns, from the saved row (null when there is none) and a change. */
export function applySettingsChange(
  row: Partial<Record<keyof AvatarSettingsFields, unknown>> | null,
  { merge, ...whole }: AvatarSettingsChange,
): Partial<AvatarSettingsFields> {
  const out: Record<string, unknown> = { ...whole };
  for (const field of MERGED_FIELDS) {
    if (!merge?.[field]) continue;
    const current = out[field] ?? row?.[field] ?? (field === "materialOverrides" ? DEFAULT_MATERIAL_OVERRIDES : {});
    out[field] = applyPatch(current, merge[field]);
  }
  return out;
}

export const mapOf = (check: (v: unknown) => boolean) => (v: unknown) => isObject(v) && Object.values(v).every(check);
const isNumber = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isBoolean = (v: unknown) => typeof v === "boolean";
export const isString = (v: unknown) => typeof v === "string";

const MATERIAL_CHECKS: Record<keyof MaterialOverrides, (v: unknown) => boolean> = {
  materialVisibility: mapOf(isBoolean),
  colorTints: mapOf(isString),
  shininess: isNumber,
  styleControls: mapOf(isNumber),
  modelControls: mapOf(isNumber),
  modelControlsBase: (v) => v === "file" || v === "startup",
};

const FIELD_CHECKS: Record<keyof AvatarSettingsFields, (v: unknown) => boolean> = {
  meshVisibility: mapOf(isBoolean),
  morphOverrides: mapOf(isNumber),
  materialOverrides: (v) => isObject(v)
    && Object.entries(v).every(([k, value]) => MATERIAL_CHECKS[k as keyof MaterialOverrides]?.(value) ?? true),
  sceneSettings: isObject,
  armSpaceOffset: isNumber,
  activePresetId: (v) => v === null || isString(v),
};

/** A patch without its removals, which has the shape of the field it patches. */
export function withoutRemovals(patch: unknown): unknown {
  if (!isObject(patch)) return patch;
  return Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null).map(([k, v]) => [k, withoutRemovals(v)]));
}

/** Reads a save request's body; a string is what's wrong with it. */
export function parseSettingsChange(body: unknown): AvatarSettingsChange | string {
  if (!isObject(body)) return "the settings must be an object";
  const change: Record<string, unknown> = {};
  for (const [field, check] of Object.entries(FIELD_CHECKS)) {
    const value = body[field];
    if (value === undefined || (value === null && field !== "activePresetId")) continue;
    if (!check(value)) return `${field} isn't valid`;
    change[field] = value;
  }
  if (body.merge === undefined) return change;
  if (!isObject(body.merge)) return "merge must be an object";
  const merge: Patch = {};
  for (const field of MERGED_FIELDS) {
    const patch = body.merge[field];
    if (patch === undefined) continue;
    if (!isObject(patch) || !FIELD_CHECKS[field](withoutRemovals(patch))) return `merge.${field} isn't valid`;
    merge[field] = patch;
  }
  return { ...change, merge };
}
