// Working memory (llm-bawt TASK-1281, docs/WORKING_MEMORY.md 6.2, 11, 16).
// Pure types and helpers for the bot editor's owner view: grouping into views,
// edit drafts, the minimal PATCH body and the delete copy the user ruled on.

export type WorkingMemoryStatus = "planned" | "active" | "blocked" | "done" | "cancelled";

export const WORKING_MEMORY_STATUSES: WorkingMemoryStatus[] = ["planned", "active", "blocked", "done", "cancelled"];

export interface WorkingMemoryRef {
  kind: string;
  id: string;
  label?: string | null;
  excerpt?: string | null;
}

export interface WorkingMemoryItem {
  id: string;
  kind: "personal" | "initiative_link";
  /** The linked task's internal id; `task_short_id` is its TASK-N, null until resolved. */
  initiative_task_id: string | null;
  task_short_id?: string | null;
  objective: string;
  status: WorkingMemoryStatus;
  next_action: string | null;
  blockers: string[];
  checkpoint: string | null;
  priority: number | null;
  refs: WorkingMemoryRef[];
  revision: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  removed_at: string | null;
}

export interface WorkingMemoryPurged {
  id: string;
  purged_at: string;
}

export interface WorkingMemoryList {
  version: number;
  items: WorkingMemoryItem[];
  purged: WorkingMemoryPurged[];
}

export type WorkingMemoryView = "active" | "blocked" | "archived" | "removed";

export const WORKING_MEMORY_VIEWS: Array<{ value: WorkingMemoryView; label: string }> = [
  { value: "active", label: "Active" },
  { value: "blocked", label: "Blocked" },
  { value: "archived", label: "Archived" },
  { value: "removed", label: "Removed" },
];

// the user's N3 ruling, verbatim (docs/WORKING_MEMORY.md 16). Shown before every
// soft delete; a soft delete is final (N2).
export const WORKING_MEMORY_DELETE_COPY =
  "Removed from working memory. The bot's current session may still show it until its next /new, " +
  "or the turn after its next manual /compact. Earlier prompts recorded in turn logs, and transcripts " +
  "already on disk, still contain it.";

export const WORKING_MEMORY_PURGE_COPY =
  "Purge erases this item's text from working memory for good. Its content-free change history stays. " +
  "Earlier prompts recorded in turn logs, and transcripts already on disk, still contain it.";

/** Which view an item belongs to. Removed wins over archived; open blocked items get their own view. */
export function viewOf(item: WorkingMemoryItem): WorkingMemoryView {
  if (item.removed_at) return "removed";
  if (item.archived_at) return "archived";
  return item.status === "blocked" ? "blocked" : "active";
}

// The server's status group order (llm-bawt working_memory/store.py _ORDER).
const STATUS_RANK: Record<WorkingMemoryStatus, number> = { active: 0, blocked: 1, planned: 2, done: 3, cancelled: 4 };

/**
 * The server's read order: status group (active, blocked, planned, done,
 * cancelled), then priority ascending with null last, then updated_at
 * descending, then id. Within a view this puts active before planned and
 * done before cancelled.
 */
export function compareItems(a: WorkingMemoryItem, b: WorkingMemoryItem): number {
  if (a.status !== b.status) return STATUS_RANK[a.status] - STATUS_RANK[b.status];
  if (a.priority !== b.priority) {
    if (a.priority === null) return 1;
    if (b.priority === null) return -1;
    return a.priority - b.priority;
  }
  if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function groupByView(items: WorkingMemoryItem[]): Record<WorkingMemoryView, WorkingMemoryItem[]> {
  const groups: Record<WorkingMemoryView, WorkingMemoryItem[]> = { active: [], blocked: [], archived: [], removed: [] };
  for (const item of items) groups[viewOf(item)].push(item);
  for (const view of Object.keys(groups) as WorkingMemoryView[]) groups[view].sort(compareItems);
  return groups;
}

/** The list with one item replaced by the server's copy, unless the list already holds a newer revision. */
export function mergeItem(list: WorkingMemoryList, item: WorkingMemoryItem): WorkingMemoryList {
  return {
    ...list,
    items: list.items.map((it) => (it.id === item.id && item.revision >= it.revision ? item : it)),
  };
}

export function isLinkItem(item: WorkingMemoryItem): boolean {
  return item.kind === "initiative_link";
}

/** Editable text fields as the form holds them. Blockers are one per line. */
export interface WorkingMemoryDraft {
  objective: string;
  status: WorkingMemoryStatus;
  next_action: string;
  blockers: string;
  checkpoint: string;
  priority: string;
}

export function toDraft(item: WorkingMemoryItem): WorkingMemoryDraft {
  return {
    objective: item.objective,
    status: item.status,
    next_action: item.next_action ?? "",
    blockers: item.blockers.join("\n"),
    checkpoint: item.checkpoint ?? "",
    priority: item.priority === null ? "" : String(item.priority),
  };
}

export type WorkingMemoryChanges = Partial<{
  objective: string;
  status: WorkingMemoryStatus;
  next_action: string | null;
  blockers: string[];
  checkpoint: string | null;
  priority: number | null;
}>;

export type DraftResult = { ok: true; changes: WorkingMemoryChanges } | { ok: false; error: string };

function optionalText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * The PATCH fields that differ from ``item``. Only changed fields are sent, so
 * an untouched field never overwrites a concurrent edit. Blank optional text
 * clears the field (explicit null). Task-linked items take the same fields as
 * any other (llm-bawt TASK-3719). Caps are the server's to enforce.
 */
export function draftChanges(item: WorkingMemoryItem, draft: WorkingMemoryDraft): DraftResult {
  const changes: WorkingMemoryChanges = {};
  const objective = draft.objective.trim();
  if (!objective) return { ok: false, error: "Objective is required." };
  if (objective !== item.objective) changes.objective = objective;
  if (draft.status !== item.status) changes.status = draft.status;

  const priorityText = draft.priority.trim();
  let priority: number | null = null;
  if (priorityText) {
    if (!/^-?\d+$/.test(priorityText)) return { ok: false, error: "Priority must be a whole number or blank." };
    priority = Number(priorityText);
  }
  if (priority !== item.priority) changes.priority = priority;

  const checkpoint = optionalText(draft.checkpoint);
  if (checkpoint !== item.checkpoint) changes.checkpoint = checkpoint;

  const nextAction = optionalText(draft.next_action);
  if (nextAction !== item.next_action) changes.next_action = nextAction;
  const blockers = draft.blockers.split("\n").map((line) => line.trim()).filter(Boolean);
  if (!sameList(blockers, item.blockers)) changes.blockers = blockers;
  return { ok: true, changes };
}

/**
 * "Keep my edits" after a revision conflict: start from the server's current
 * values and lay over only the fields the user changed relative to the revision they
 * started from. A field they never touched takes the concurrent value, so the
 * next PATCH can't revert someone else's change to it.
 */
export function rebaseDraft(
  startedFrom: WorkingMemoryItem,
  draft: WorkingMemoryDraft,
  current: WorkingMemoryItem,
): WorkingMemoryDraft {
  const original = toDraft(startedFrom);
  const rebased = toDraft(current);
  for (const key of Object.keys(draft) as Array<keyof WorkingMemoryDraft>) {
    if (draft[key] !== original[key]) (rebased as Record<keyof WorkingMemoryDraft, string>)[key] = draft[key];
  }
  return rebased;
}

/** Field names whose value differs between two revisions of an item, for the conflict banner. */
export function changedFields(before: WorkingMemoryItem, after: WorkingMemoryItem): string[] {
  const fields: Array<keyof WorkingMemoryItem> = [
    "objective", "status", "next_action", "blockers", "checkpoint", "priority", "refs", "removed_at",
  ];
  return fields.filter((field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]));
}
