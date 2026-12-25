// TASK-1396: open UIs follow task writes from the unified event stream
// instead of polling. llm-bawt publishes, after every committed task write,
//   { _type: "task_changed", task_ids: ["<AgentTask.id>", ...] | null, rows?: [...] }
// TASK-3987: `rows` are the changed tasks' board rows, written into the grid
// cache in place. The smaller views below still refetch. A null (or malformed) id set means "unknown set":
// refresh every task view, exactly like the SSE hello/reconnect path, which
// covers events a disconnected tab missed.
//
// TASK-1402: project writes (create/rename/delete) publish
//   { _type: "project_changed", project_ids: ["<AgentProject.id>", ...] | null }
// on the same stream, through the same handler. Task rows embed the project's
// name and color, and a delete unassigns its tasks, so it is a full refresh.

import type { QueryClient, Query } from "@tanstack/react-query";
import { TASKS_GRID_QUERY_KEY, TASKS_TEXT_QUERY_KEY, type AllTasksRow, type GridChange } from "@/app/(app)/(dashboard)/tasks/_components/useTasksGrid";
import { FLEET_QUERY_KEY } from "@/app/(app)/(dashboard)/tasks/board/useFleetTasks";
import { BLOCKED_TASK_COUNT_QUERY_KEY, newerBlockedCount, type StampedCount } from "./useBlockedTaskCount";
import { PROJECT_LIST_QUERY } from "./api";
import { TASK_CONVERSATION_CONTEXT_QUERY_KEY } from "./taskContext/useTaskConversationContext";
import { TASK_HOME_QUERY_KEY } from "@/lib/taskHome";
import { BOT_ACTION_TASKS_QUERY_KEY, type AgentTask } from "./api";
import { RELEASES_QUERY_KEY } from "@/app/(app)/(dashboard)/tasks/releases/releasesQueryKey";

/** Window event dispatchUnifiedEvent re-emits task_changed as. */
export const TASK_CHANGED_WINDOW_EVENT = "app:task-changed";

/** Window that coalesces a burst of writes (e.g. a reorder) into one refetch. */
export const TASK_CHANGE_COALESCE_MS = 250;

/**
 * Task views that read many tasks at once. The event carries no status, so
 * any change may move a row between lanes, counts or filters: refresh them all.
 */
export const TASK_COLLECTION_QUERY_KEYS: readonly (readonly unknown[])[] = [
  BLOCKED_TASK_COUNT_QUERY_KEY, // Tasks nav badge
  TASKS_GRID_QUERY_KEY, // All Tasks grid/list, Board (incl. focus lane), Projects
  ["relay-timeline"], // Relay timeline task lanes
  FLEET_QUERY_KEY, // Board fleet strip: each bot's current task (TASK-2107)
  BOT_ACTION_TASKS_QUERY_KEY, // Open Campus or rail bot action card (TASK-2578)
  TASK_HOME_QUERY_KEY, // Home summary and recent changes (TASK-1536)
  RELEASES_QUERY_KEY, // Releases page (TASK-2694)
];

/** Detail queries are ["task", <id or shortId>]; see TaskModal. */
const TASK_DETAIL_ROOT = "task";

/** Task ids from a task_changed event, or null when every task view must refresh. */
export function taskChangedIds(event: unknown): string[] | null {
  const { _type: type, task_ids: ids } = (event ?? {}) as { _type?: unknown; task_ids?: unknown };
  if (type === "project_changed") return null;
  if (!Array.isArray(ids) || ids.length === 0) return null;
  if (!ids.every((id): id is string => typeof id === "string" && id.length > 0)) return null;
  return ids;
}

/**
 * Whether a detail query shows one of the changed tasks. The event names
 * AgentTask.id, but the modal may be keyed by shortId, so the cached row's
 * own id is checked too; a detail with no cached row yet is always refreshed.
 */
export function isChangedTaskDetail(query: Pick<Query, "queryKey" | "state">, ids: ReadonlySet<string> | null): boolean {
  const [root, ref] = query.queryKey;
  if (root !== TASK_DETAIL_ROOT) return false;
  if (ids === null) return true;
  if (typeof ref === "string" && ids.has(ref)) return true;
  const cachedId = (query.state.data as { id?: unknown } | undefined)?.id;
  // No cached row yet (first GET in flight, or it failed): the ref may be a
  // shortId for a changed task, and that GET may predate the write. Refresh.
  if (typeof cachedId !== "string") return true;
  return ids.has(cachedId);
}

/** TASK-1534: a task's change history, keyed by AgentTask.id. */
export const TASK_HISTORY_ROOT = "task-change-history";

/** Whether a change history query belongs to one of the changed tasks. */
export function isChangedTaskHistory(query: Pick<Query, "queryKey">, ids: ReadonlySet<string> | null): boolean {
  const [root, taskId] = query.queryKey;
  return root === TASK_HISTORY_ROOT && (ids === null || (typeof taskId === "string" && ids.has(taskId)));
}

/** A card's reviews (keyed by AgentTask.id) and commits (keyed by whichever ref its view has). */
const TASK_REVIEWS_ROOT = "task-reviews";
const TASK_COMMITS_ROOTS: readonly unknown[] = ["task-commits", "task-commits-foreign"];

/**
 * Whether a reviews, commits or conversations (TASK-4034) query belongs to one
 * of the changed tasks. Commits of an unknown short id count; conversations
 * don't, since an open card always has its task cached.
 */
function isChangedTaskEvidence(client: QueryClient, query: Pick<Query, "queryKey">, ids: ReadonlySet<string> | null): boolean {
  const [root, ref] = query.queryKey;
  if (root === TASK_REVIEWS_ROOT) return ids === null || (typeof ref === "string" && ids.has(ref));
  const conversations = root === TASK_CONVERSATION_CONTEXT_QUERY_KEY;
  if (!conversations && !TASK_COMMITS_ROOTS.includes(root) || typeof ref !== "string") return false;
  if (ids === null || ids.has(ref)) return true;
  const known = client.getQueryCache().findAll({ queryKey: [TASK_DETAIL_ROOT] })
    .map((detail) => detail.state.data as AgentTask | undefined)
    .find((task) => task?.id === ref || task?.shortId === ref);
  return known ? ids.has(known.id) : !conversations;
}

/**
 * TASK-3180: the server's BLOCKED total after the write and its read stamp
 * (database clock, epoch ms), when the event carries both. The nav badge takes
 * it in place instead of re-counting over HTTP.
 */
export function taskChangedBlockedCount(event: unknown): { count: number; at: number } | null {
  const { blocked_count: count, blocked_count_at: at } = (event ?? {}) as { blocked_count?: unknown; blocked_count_at?: unknown };
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return null;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return null;
  return { count, at };
}

/** TASK-3987: the changed tasks' board rows, when the event carries them under a read stamp. */
export function taskChangedRows(event: unknown): GridChange | null {
  const ids = taskChangedIds(event);
  const { rows, blocked_count_at: at } = (event ?? {}) as { rows?: unknown; blocked_count_at?: unknown };
  if (ids === null || !Array.isArray(rows) || typeof at !== "number" || !Number.isFinite(at)) return null;
  return { ids, rows: rows as AllTasksRow[], at };
}

/**
 * Applies a stamped BLOCKED total to the badge cache if it is newer than what
 * the cache holds (from either path). An in-flight HTTP re-count is left to
 * finish: it may hold a fresher stamp, and its queryFn compares against the
 * cache when it resolves. Returns whether the count was applied.
 */
export function applyBlockedCount(client: QueryClient, blocked: StampedCount): boolean {
  const prev = client.getQueryData<StampedCount>(BLOCKED_TASK_COUNT_QUERY_KEY);
  const next = newerBlockedCount(prev, blocked);
  if (next === prev) return false;
  client.setQueryData(BLOCKED_TASK_COUNT_QUERY_KEY, next);
  return true;
}

/**
 * Refresh every task view affected by a change to `ids` (null = all tasks).
 * `known` names what every event in the batch carried, so it is already
 * current and is not refetched: the BLOCKED total, and the changed grid rows.
 */
export function invalidateTaskQueries(
  queryClient: QueryClient,
  ids: ReadonlySet<string> | null,
  known: { blockedCount?: boolean; gridRows?: boolean } = {},
): void {
  // React Query otherwise reuses an initial fetch (no cached data), even if
  // it started before the change. Refresh the open popup from a new snapshot.
  void queryClient.cancelQueries({
    queryKey: BOT_ACTION_TASKS_QUERY_KEY,
    predicate: (query) => query.state.data === undefined && query.state.fetchStatus === "fetching",
  });
  // Project names and colors change with a project, never with a task's edit.
  if (ids === null) void queryClient.invalidateQueries({ queryKey: PROJECT_LIST_QUERY.queryKey });
  for (const queryKey of TASK_COLLECTION_QUERY_KEYS) {
    if (known.blockedCount && queryKey === BLOCKED_TASK_COUNT_QUERY_KEY) continue;
    // The rows are in place; only an open full-text search has to ask again.
    const stale = known.gridRows && queryKey === TASKS_GRID_QUERY_KEY ? TASKS_TEXT_QUERY_KEY : queryKey;
    void queryClient.invalidateQueries({ queryKey: stale });
  }
  void queryClient.invalidateQueries({ predicate: (query) => isChangedTaskDetail(query, ids) || isChangedTaskHistory(query, ids)
    || isChangedTaskEvidence(queryClient, query, ids) });
}

/** Window event dispatchUnifiedEvent re-emits inter_bot_delivery as. */
export const DELIVERY_WINDOW_EVENT = "app:inter-bot-delivery";

/**
 * TASK-3976: an open card's "waiting for the bot to start" line follows its
 * delivery. A start or finish is written into the cache; a dead delivery is
 * re-read instead, because that read is what releases the card's claim.
 */
export function applyDispatchDelivery(client: QueryClient, event: unknown): void {
  const { delivery_id: deliveryId, status, task_id: taskRef } = (event ?? {}) as Record<string, unknown>;
  if (typeof deliveryId !== "string" || !deliveryId) return;
  const next = status === "DISPATCHING" ? "started" : status === "DELIVERED" ? "delivered" : null;
  if (!next && status !== "FAILED" && status !== "CANCELLED") return;
  for (const query of client.getQueryCache().findAll({ queryKey: [TASK_DETAIL_ROOT] })) {
    const task = query.state.data as AgentTask | undefined;
    const receipt = task?.dispatchDelivery;
    if (task && receipt?.deliveryId === deliveryId) {
      // Events can arrive late: a receipt only moves forward.
      if (receipt.status !== "queued" && receipt.status !== "started") continue;
      if (next) client.setQueryData<AgentTask>(query.queryKey, { ...task, dispatchDelivery: { ...receipt, status: next } });
    }
    // A read already in flight may predate this event and would undo it.
    const ofTask = receipt?.deliveryId === deliveryId
      || (typeof taskRef === "string" && [query.queryKey[1], task?.id, task?.shortId].includes(taskRef));
    if (ofTask && (!next || query.state.fetchStatus === "fetching")) {
      void client.invalidateQueries({ queryKey: query.queryKey, exact: true });
    }
  }
}

type Timer = ReturnType<typeof setTimeout>;

/**
 * Batches task changes for TASK_CHANGE_COALESCE_MS, then flushes once with
 * the union of ids. Any null in the window makes the flush a full refresh.
 */
export function createTaskChangeCoalescer(
  flush: (ids: ReadonlySet<string> | null) => void,
  windowMs: number = TASK_CHANGE_COALESCE_MS,
  timers: { set: (fn: () => void, ms: number) => Timer; clear: (t: Timer) => void } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (t) => clearTimeout(t),
  },
) {
  let pending: Set<string> | null | undefined; // undefined = nothing queued
  let timer: Timer | null = null;

  const run = () => {
    timer = null;
    const ids = pending;
    pending = undefined;
    if (ids !== undefined) flush(ids);
  };

  return {
    push(ids: readonly string[] | null) {
      if (ids === null || pending === null) pending = null;
      else {
        const queued = (pending ??= new Set<string>());
        for (const id of ids) queued.add(id);
      }
      if (timer === null) timer = timers.set(run, windowMs);
    },
    dispose() {
      if (timer !== null) timers.clear(timer);
      timer = null;
      pending = undefined;
    },
  };
}
