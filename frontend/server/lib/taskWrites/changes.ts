/**
 * TASK-1534: the compact field changes a task write records on its audit
 * event. Small typed values (priority, project, flags, short IDs) carry
 * from/to; free-form text only says that it changed (and whether it was
 * cleared), so no body, diff or row ever lands in the activity log.
 */

import { readImageLabels } from "@/lib/taskImageLabels";

/** A field whose old and new values are both stored (each bounded and non-free-form). */
export const VALUE_FIELDS = ["priority", "projectId", "planned", "modelId", "waitingOn", "coordinatorBotId"] as const;
/** A free-form field: the event records only that it changed. */
export const TEXT_FIELDS = ["title", "description", "outcome", "response", "blockedReason", "waitingReason", "checkLinks", "specArtifacts"] as const;

type ValueField = typeof VALUE_FIELDS[number];
type TextField = typeof TEXT_FIELDS[number];

export type TaskFieldChange =
  | { field: ValueField; from: string | boolean | null; to: string | boolean | null }
  | { field: TextField; cleared?: true }
  | { field: "dependsOn"; added: string[]; removed: string[] }
  | { field: "labels"; added: string[]; removed: string[] }
  | { field: "imageUrls"; added: number; removed: number }
  | { field: "imageLabels"; changed: number }
  | { field: "position"; from: number; to: number };

export type ChangeSnapshot = Partial<Record<ValueField | TextField, unknown>> & {
  imageUrls?: string[];
  /** Stored label JSON (TASK-2494); the event records only how many images' labels changed. */
  imageLabels?: unknown;
  labels?: string[];
  position?: number;
};

/** Stored ids and enums are short; anything longer is cut so one bad value cannot bloat an event. */
const MAX_VALUE = 80;
function bounded(value: unknown): string | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  const s = String(value);
  return s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE)}…` : s;
}

function sameText(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (v === undefined ? null : typeof v === "string" ? v : JSON.stringify(v));
  return norm(a) === norm(b);
}

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
}

/**
 * The fields that actually differ between `before` and `after`, in a stable
 * order. Only fields present in `after` are compared, so a write that
 * re-sends an unchanged value records nothing for it.
 */
export function taskFieldChanges(
  before: ChangeSnapshot,
  after: ChangeSnapshot,
  deps?: { added: string[]; removed: string[] },
): TaskFieldChange[] {
  const changes: TaskFieldChange[] = [];
  for (const field of VALUE_FIELDS) {
    if (!(field in after)) continue;
    const from = bounded(before[field]);
    const to = bounded(after[field]);
    if (from !== to) changes.push({ field, from, to });
  }
  for (const field of TEXT_FIELDS) {
    if (!(field in after) || sameText(before[field], after[field])) continue;
    changes.push(isEmpty(after[field]) ? { field, cleared: true } : { field });
  }
  if (after.imageUrls !== undefined) {
    const old = new Set(before.imageUrls ?? []);
    const next = new Set(after.imageUrls);
    const added = [...next].filter((u) => !old.has(u)).length;
    const removed = [...old].filter((u) => !next.has(u)).length;
    if (added || removed) changes.push({ field: "imageUrls", added, removed });
  }
  if (after.imageLabels !== undefined) {
    const old = readImageLabels(before.imageLabels);
    const next = readImageLabels(after.imageLabels);
    const changed = new Set([...Object.keys(old), ...Object.keys(next)]);
    const count = [...changed].filter((u) => old[u]?.role !== next[u]?.role || old[u]?.caption !== next[u]?.caption).length;
    if (count) changes.push({ field: "imageLabels", changed: count });
  }
  if (after.labels !== undefined) {
    const old = before.labels ?? [];
    const next = after.labels;
    const added = next.filter((label) => !old.includes(label));
    const removed = old.filter((label) => !next.includes(label));
    if (added.length || removed.length) changes.push({ field: "labels", added, removed });
  }
  if (deps && (deps.added.length || deps.removed.length)) {
    changes.push({ field: "dependsOn", added: deps.added, removed: deps.removed });
  }
  if (after.position !== undefined && before.position !== undefined && after.position !== before.position) {
    changes.push({ field: "position", from: before.position, to: after.position });
  }
  return changes;
}
