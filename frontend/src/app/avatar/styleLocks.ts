import type { MaterialOverrides } from "./types";
import { styleOffKey } from "./styleLayers";

/** Style locks: a locked setting keeps its current value when a preset is
 *  applied or a Reset runs. Locks are per model, stored on this device, and
 *  never saved into a preset. Each key names exactly one setting:
 *  mesh:<name>, morph:<mesh::morph>, shininess, style:<id>, ctrl:<param>,
 *  mat:<mesh::material> (that material's visibility and tint). */
export type StyleLocks = ReadonlySet<string>;

export const lockKey = {
  mesh: (name: string) => `mesh:${name}`,
  morph: (key: string) => `morph:${key}`,
  shininess: () => "shininess",
  style: (id: string) => `style:${id}`,
  ctrl: (param: string) => `ctrl:${param}`,
  mat: (key: string) => `mat:${key}`,
};

export interface LookState {
  meshVisibility: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  materialOverrides: MaterialOverrides;
}

const STORAGE_PREFIX = "avatar-style-locks:";

export function loadLocks(modelPath: string, storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): Set<string> {
  try {
    const raw = storage?.getItem(STORAGE_PREFIX + modelPath);
    const arr: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveLocks(modelPath: string, locks: StyleLocks, storage: Pick<Storage, "setItem" | "removeItem"> | undefined = globalThis.localStorage): void {
  try {
    if (locks.size === 0) storage?.removeItem(STORAGE_PREFIX + modelPath);
    else storage?.setItem(STORAGE_PREFIX + modelPath, JSON.stringify([...locks].sort()));
  } catch {
    /* storage full or blocked: locks last for this session only */
  }
}

/** Copy `keys` from `from` into `into` (a missing key stays missing). */
function keep<T>(into: Record<string, T> | undefined, from: Record<string, T> | undefined, keys: string[]): Record<string, T> | undefined {
  if (keys.length === 0) return into;
  const out = { ...(into ?? {}) };
  for (const k of keys) {
    if (from && k in from) out[k] = from[k];
    else delete out[k];
  }
  return into === undefined && Object.keys(out).length === 0 ? undefined : out;
}

function keysWith(locks: StyleLocks, prefix: string): string[] {
  const out: string[] = [];
  for (const l of locks) if (l.startsWith(prefix)) out.push(l.slice(prefix.length));
  return out;
}

/** `next` with every locked setting taken from `current`. */
export function keepLocked(next: LookState, current: LookState, locks: StyleLocks): LookState {
  if (locks.size === 0) return next;
  const styleIds = keysWith(locks, "style:").flatMap((id) => [id, styleOffKey(id)]);
  const mats = keysWith(locks, "mat:");
  const nm = next.materialOverrides;
  const cm = current.materialOverrides;
  const materialOverrides: MaterialOverrides = {
    ...nm,
    shininess: locks.has("shininess") ? cm.shininess : nm.shininess,
    materialVisibility: keep(nm.materialVisibility, cm.materialVisibility, mats) ?? {},
    colorTints: keep(nm.colorTints, cm.colorTints, mats) ?? {},
  };
  const styleControls = keep(nm.styleControls, cm.styleControls, styleIds);
  if (styleControls === undefined) delete materialOverrides.styleControls; else materialOverrides.styleControls = styleControls;
  const modelControls = keep(nm.modelControls, cm.modelControls, keysWith(locks, "ctrl:"));
  if (modelControls === undefined) delete materialOverrides.modelControls; else materialOverrides.modelControls = modelControls;
  return {
    meshVisibility: keep(next.meshVisibility, current.meshVisibility, keysWith(locks, "mesh:")) ?? {},
    morphOverrides: keep(next.morphOverrides, current.morphOverrides, keysWith(locks, "morph:")) ?? {},
    materialOverrides,
  };
}

/** Whether keeping the locked settings leaves the look different from `target`. */
export function lockedDiffers(current: LookState, target: LookState, locks: StyleLocks): boolean {
  const c = current.materialOverrides;
  const t = target.materialOverrides;
  for (const l of locks) {
    const [kind, ...rest] = l.split(":");
    const k = rest.join(":");
    const differs =
      kind === "shininess" ? c.shininess !== t.shininess
      : kind === "mesh" ? current.meshVisibility[k] !== target.meshVisibility[k]
      : kind === "morph" ? current.morphOverrides[k] !== target.morphOverrides[k]
      : kind === "style" ? c.styleControls?.[k] !== t.styleControls?.[k] || c.styleControls?.[styleOffKey(k)] !== t.styleControls?.[styleOffKey(k)]
      : kind === "ctrl" ? c.modelControls?.[k] !== t.modelControls?.[k]
      : kind === "mat" ? c.materialVisibility?.[k] !== t.materialVisibility?.[k] || c.colorTints?.[k] !== t.colorTints?.[k]
      : false;
    if (differs) return true;
  }
  return false;
}

/** What a group Reset leaves: only the locked entries of `values`. */
function keepOnly(values: Record<string, number> | undefined, keys: string[]): Record<string, number> | undefined {
  if (!values) return undefined;
  const out: Record<string, number> = {};
  for (const k of keys) if (k in values) out[k] = values[k];
  return Object.keys(out).length ? out : undefined;
}

export function keepLockedStyle(values: Record<string, number> | undefined, locks: StyleLocks | undefined): Record<string, number> | undefined {
  return locks ? keepOnly(values, keysWith(locks, "style:").flatMap((id) => [id, styleOffKey(id)])) : undefined;
}

/** Reset only these controls (value and off state), keeping locked ones and
 *  every other control's value. */
export function resetStyleControls(
  values: Record<string, number> | undefined,
  controls: readonly { id: string }[],
  locks: StyleLocks | undefined,
): Record<string, number> | undefined {
  if (!values) return undefined;
  const next = { ...values };
  for (const c of controls) {
    if (locks?.has(lockKey.style(c.id))) continue;
    delete next[c.id];
    delete next[styleOffKey(c.id)];
  }
  return Object.keys(next).length ? next : undefined;
}

export function keepLockedControls(values: Record<string, number> | undefined, locks: StyleLocks | undefined): Record<string, number> | undefined {
  return locks ? keepOnly(values, keysWith(locks, "ctrl:")) : undefined;
}
