import { describeTaskEvent } from "@/lib/taskChangeLabels";

const SCALAR_FIELDS = new Set(["priority", "planned", "waitingOn"]);
const FIELDS = new Set([
  "title", "description", "outcome", "response", "blockedReason", "waitingReason",
  "checkLinks", "specArtifacts", "priority", "projectId", "planned", "modelId", "waitingOn",
  "position", "dependsOn", "imageUrls",
]);
const bounded = (value: unknown) => typeof value === "string" ? value.slice(0, 80)
  : typeof value === "boolean" || typeof value === "number" ? value : null;
const ids = (value: unknown) => Array.isArray(value)
  ? value.filter((id): id is string => typeof id === "string" && /^TASK-\d+$/.test(id)).slice(0, 5) : [];

/** Older audit rows may carry bodies. Never send those to the home feed. */
export function taskHomeLabel(type: string, raw: unknown): string {
  const meta = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  let compact: Record<string, unknown> = {};
  if (type === "task.updated" && Array.isArray(meta.changes)) {
    compact.changes = meta.changes.slice(0, 20).flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const change = entry as Record<string, unknown>;
      if (typeof change.field !== "string" || !FIELDS.has(change.field)) return [];
      return [{
        field: change.field, cleared: change.cleared === true,
        ...(SCALAR_FIELDS.has(change.field) && { from: bounded(change.from), to: bounded(change.to) }),
        ...(change.field === "projectId" && { to: !!change.to }),
        ...(change.field === "dependsOn" && { added: ids(change.added), removed: ids(change.removed) }),
        ...(change.field === "imageUrls" && {
          added: Number.isSafeInteger(change.added) ? change.added : 0,
          removed: Number.isSafeInteger(change.removed) ? change.removed : 0,
        }),
      }];
    });
  } else if (type === "task.status_changed" || type === "step.status_changed") {
    // No step title: old rows may contain arbitrary content there.
    compact = { from: bounded(meta.from), to: bounded(meta.to) };
  } else if (type === "task.assigned") {
    compact = { botId: bounded(meta.botId) };
  } else if (type === "task.focus_changed" || type === "task.archive_changed") {
    compact = { to: meta.to == null ? null : Boolean(meta.to) };
  } else if (type === "task.review_added") {
    compact = { verdict: bounded(meta.verdict) };
  } else if (type === "step.created") {
    compact = { count: Number.isSafeInteger(meta.count) ? meta.count : 1 };
  } else if (type === "step.updated") {
    compact = { fields: Array.isArray(meta.fields) ? meta.fields.filter((field) => ["title", "output", "type", "filePath"].includes(String(field))) : [] };
  }
  return describeTaskEvent({ type, meta: compact }).slice(0, 360);
}
