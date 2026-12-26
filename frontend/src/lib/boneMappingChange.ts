/**
 * TASK-4201: a model's saved bone mapping, shared by Studio's Bones tab and the
 * server. A save carries only the bones and shapes that changed, so two open
 * windows keep each other's edits, as avatar settings do (avatarSettings.ts).
 */
import { applyPatch, diff, isObject, isString, mapOf, withoutRemovals, type Patch } from "./avatarSettings";

/** Which of a model's shapes drive lip sync and blinking, as "MeshName::MorphName". */
export interface MorphTargetMappings {
  mouthOpen?: string;
  blink?: string;
}

export interface BoneMappingFields {
  mapping: Record<string, string>;
  morphTargets: MorphTargetMappings;
}
const FIELDS = ["mapping", "morphTargets"] as const;

export interface BoneMappingChange {
  rigType: string;
  allBoneNames: string[] | null;
  /** What the editor started from, used where nothing is saved yet. */
  start: BoneMappingFields;
  /** Per field, only what changed; a null removes that entry. */
  merge: Partial<Record<keyof BoneMappingFields, Patch>>;
}

/** The part of a save that says what went from `start` to `next`. */
export function boneMappingChange(start: BoneMappingFields, next: BoneMappingFields): Pick<BoneMappingChange, "start" | "merge"> {
  const merge: BoneMappingChange["merge"] = {};
  for (const field of FIELDS) {
    const patch = diff(start[field], next[field]);
    if (patch !== undefined) merge[field] = patch as Patch;
  }
  return { start, merge };
}

/** Both fields to store, from the saved row (null when there is none) and a change.
 *  An empty saved mapping counts as none: the editor shows a guess for it. */
export function applyBoneMappingChange(
  row: { mapping?: unknown; morphTargets?: unknown } | null, { start, merge }: Pick<BoneMappingChange, "start" | "merge">,
): BoneMappingFields {
  const mapping = isObject(row?.mapping) && Object.keys(row.mapping).length ? row.mapping : start.mapping;
  return {
    mapping: applyPatch(mapping, merge.mapping ?? {}) as BoneMappingFields["mapping"],
    morphTargets: applyPatch(row?.morphTargets ?? start.morphTargets, merge.morphTargets ?? {}) as MorphTargetMappings,
  };
}

/** `saved` plus the edits made since `sent` went out. */
export function keepLaterEdits<T extends object>(saved: T, sent: T, current: T): T {
  return applyPatch(saved, diff(sent, current) ?? {}) as T;
}

const isNames = mapOf(isString);

/** Reads a save request's body; a string is what's wrong with it. */
export function parseBoneMappingChange(body: unknown): BoneMappingChange | string {
  if (!isObject(body)) return "the bone mapping must be an object";
  const { rigType = "unknown", allBoneNames = null, start, merge } = body;
  if (!isString(rigType)) return "rigType isn't valid";
  if (allBoneNames !== null && !(Array.isArray(allBoneNames) && allBoneNames.every(isString))) return "allBoneNames isn't valid";
  if (!isObject(start) || !isObject(merge)) return "start and merge must be objects";
  for (const field of FIELDS) {
    if (!isNames(start[field])) return `start.${field} isn't valid`;
    if (merge[field] !== undefined && !isNames(withoutRemovals(merge[field]))) return `merge.${field} isn't valid`;
  }
  return {
    rigType, allBoneNames, start: start as unknown as BoneMappingFields, merge: merge as BoneMappingChange["merge"],
  };
}
