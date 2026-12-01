/** working_memory/store.py item_dict + list_items; no live memory reads. */
import { asRecord, clip, finishedResult, list, mcpTool, plural, str, toolArgs, unwrapToolResult } from "./parse";

export interface WorkingMemoryItem {
  objective?: string;
  status?: string;
  taskShortId?: string;
  taskStatus?: string;
  taskTitle?: string;
  nextAction?: string;
  blockers: string[];
  checkpoint?: string;
}

export interface WorkingMemoryView {
  items: WorkingMemoryItem[];
  total: number;
  unrecognized: number;
}

/** One stored item, shaped for display; null when it is not an object. */
export function workingMemoryItem(value: unknown): WorkingMemoryItem | null {
  const item = asRecord(value);
  if (!item) return null;
  const taskId = str(item.task_short_id) ?? str(item.initiative_task_id);
  return {
    objective: str(item.objective) ?? str(item.title),
    status: str(item.status),
    taskShortId: taskId && /^TASK-\d+$/.test(taskId) ? taskId : undefined,
    taskStatus: str(item.task_status),
    taskTitle: str(item.task_title),
    nextAction: str(item.next_action),
    blockers: list(item.blockers).map(str).filter((text): text is string => !!text),
    checkpoint: str(item.checkpoint),
  };
}

function shape(value: unknown): WorkingMemoryView | null {
  const raw = asRecord(value);
  if (!raw || raw.error != null || !Array.isArray(raw.items)) return null;
  const items = raw.items.map(workingMemoryItem).filter((item): item is WorkingMemoryItem => item !== null);
  return { items, total: raw.items.length, unrecognized: raw.items.length - items.length };
}

export const parseWorkingMemory = (raw: unknown) => unwrapToolResult(raw, shape);

export function workingMemorySummary(call: { status?: string; error?: boolean; result?: unknown }): string | null {
  const view = finishedResult(call, parseWorkingMemory);
  if (!view) return null;
  const active = view.items.filter(item => item.status === "active").length;
  const blocked = view.items.filter(item => item.status === "blocked").length;
  return [plural(view.total, "entry", "entries"), active ? `${active} active` : null, blocked ? `${blocked} blocked` : null]
    .filter(Boolean).join(" · ");
}

/** working_memory_create / _update (store.py bot_create, bot_update). */
export type WorkingMemoryWrite =
  | { outcome: "created" | "replayed" | "updated" | "unchanged" | "archived"; item: WorkingMemoryItem }
  | { outcome: "conflict"; item: WorkingMemoryItem | null; message?: string }
  | { outcome: "failed"; code: string; message?: string };

const ARCHIVED = new Set(["done", "cancelled"]);
export const isWorkingMemoryWriteName = mcpTool("working_memory_create", "working_memory_update");

function writeShape(value: unknown): WorkingMemoryWrite | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const code = str(raw.error);
  if (code === "revision_conflict") return { outcome: "conflict", item: workingMemoryItem(raw.item), message: str(raw.message) };
  if (code) return { outcome: "failed", code, message: str(raw.message) };
  const item = workingMemoryItem(raw.item);
  if (!item) return null;
  if (raw.replayed === true) return { outcome: "replayed", item };
  if (raw.replayed === false) return { outcome: "created", item };
  if (raw.changed === false) return { outcome: "unchanged", item };
  if (raw.changed === true) return { outcome: ARCHIVED.has(item.status ?? "") ? "archived" : "updated", item };
  return null;
}

export const parseWorkingMemoryWrite = (raw: unknown) => unwrapToolResult(raw, writeShape);

/** The tool returned a refusal as ordinary JSON, so the SDK did not flag it. */
export function workingMemoryWriteRefused(call: { name?: string; result?: unknown }): boolean {
  if (!call.name || !isWorkingMemoryWriteName(call.name)) return false;
  const outcome = parseWorkingMemoryWrite(call.result)?.outcome;
  return outcome === "failed" || outcome === "conflict";
}

const FIELD_LABELS: Record<string, string> = {
  objective: "objective", status: "status", next_action: "next action", blockers: "blockers",
  checkpoint: "checkpoint", priority: "priority", refs: "refs",
};

/** Fields an update asked to set or clear, from its own arguments. */
export function workingMemoryChangedFields(args: unknown): string[] {
  const request = toolArgs(args);
  const cleared = list(request.clear).map(str);
  return Object.keys(FIELD_LABELS)
    .filter(field => request[field] != null || cleared.includes(field))
    .map(field => FIELD_LABELS[field]);
}

export const WRITE_HEADLINE: Record<WorkingMemoryWrite["outcome"], string> = {
  created: "Saved a new note", replayed: "Already saved", updated: "Updated note", unchanged: "No change",
  archived: "Archived note", conflict: "Not saved: note changed since last read", failed: "Not saved",
};

export function workingMemoryWriteSummary(call: { name?: string; status?: string; error?: boolean; result?: unknown; arguments?: unknown }): string | null {
  const write = finishedResult(call, parseWorkingMemoryWrite);
  if (!write) return null;
  if (write.outcome === "failed") return `Not saved: ${clip(write.message ?? write.code, 70)}`;
  if (write.outcome === "conflict") return WRITE_HEADLINE.conflict;
  const { item } = write;
  const lead = write.outcome === "created" ? "New note" : write.outcome === "updated"
    ? `Updated ${workingMemoryChangedFields(call.arguments).join(", ") || "note"}`
    : WRITE_HEADLINE[write.outcome];
  return [lead, item.status, item.taskShortId].filter(Boolean).join(" · ");
}
