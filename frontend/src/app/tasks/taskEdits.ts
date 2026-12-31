"use client";

import { replaceEqualDeep, useMutation, useQueryClient, type MutationOptions, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { PROJECT_LIST_QUERY, agentsApi, type AgentProject, type AgentTask } from "@/app/tasks/api";
import { clearsFocus } from "@/lib/taskFocus";
import { applyImageLabelsEdit, readImageLabels } from "@/lib/taskImageLabels";
import { applyLabelEdit } from "@/lib/taskLabels";
import { TASKS_GRID_QUERY_KEY, type AllTasksRow, type TasksGrid as Grid } from "@/app/(app)/(dashboard)/tasks/_components/useTasksGrid";
import { optimisticFocusRank } from "@/app/(app)/(dashboard)/tasks/_components/focusChipState";
import { applyMove, movedFields } from "@/app/(app)/(dashboard)/tasks/board/boardModel";
import { applyTaskImageEdit } from "./taskImageEdit";
import { invalidateTaskQueries } from "./taskChangedEvents";

/** One task edit: its id plus the PATCH fields. `shortId` only names it in messages. */
export type TaskEdit = Parameters<typeof agentsApi.updateTask>[1] & { id: string; shortId?: string };

type CachedTask = AgentTask | AllTasksRow;
type Fields = Record<string, unknown>;
/** Where a cached copy lives: the grid every list and board reads, or an open task. */
type Place = "grid" | "detail";

const DETAIL_KEY = ["task"] as const;
const CACHE_KEYS: readonly QueryKey[] = [TASKS_GRID_QUERY_KEY, DETAIL_KEY];
const EDIT_KEY = ["task-edit"] as const;

/** Grid rows carry excerpts and counts in place of these, so an edit leaves them to the refetch. */
const GRID_DERIVED = new Set(["description", "response", "steps"]);

/** PATCH fields that land on the task as sent; the rest are instructions the server works out. */
const PLAIN_FIELDS: ReadonlySet<string> = new Set([
  "title", "description", "outcome", "priority", "response", "modelId", "projectId", "agentBotId", "coordinatorBotId", "imageUrls", "planned",
  "blockedReason", "waitingOn", "waitingReason",
] satisfies (keyof TaskEdit)[]);

/**
 * Write `change(task, place)` into every cached copy of every task (null =
 * leave it). Returns an undo that puts back only the fields it wrote, and only
 * where they still hold what it wrote, so a newer edit or refetch survives.
 */
export function changeCachedTasks(client: QueryClient, change: (task: CachedTask, place: Place) => Fields | null): () => void {
  const written: Array<{ id: string; place: Place; field: string; before: unknown; after: unknown }> = [];
  const update = <T extends CachedTask>(place: Place) => (task: T): T => {
    const fields = change(task, place);
    if (!fields) return task;
    const row = task as unknown as Fields;
    const names = Object.keys(fields).filter((f) => fields[f] !== row[f] && !(place === "grid" && GRID_DERIVED.has(f)));
    if (names.length === 0) return task;
    const next: Fields = { ...row };
    for (const field of names) {
      written.push({ id: task.id, place, field, before: row[field], after: fields[field] });
      next[field] = fields[field];
    }
    return next as unknown as T;
  };
  const write = <T>(key: QueryKey, fn: (data: T) => T) => {
    const data = client.getQueryData<T>(key);
    if (data === undefined || data === null) return;
    const next = fn(data);
    if (next !== data) client.setQueryData<T>(key, next);
  };

  write<Grid>(TASKS_GRID_QUERY_KEY, (grid) => {
    const tasks = grid.tasks.map(update<AllTasksRow>("grid"));
    return tasks.some((t, i) => t !== grid.tasks[i]) ? { ...grid, tasks } : grid;
  });
  for (const [key] of client.getQueriesData<AgentTask>({ queryKey: DETAIL_KEY })) write<AgentTask>(key, update<AgentTask>("detail"));

  return () => {
    if (written.length === 0) return;
    changeCachedTasks(client, (task, place) => {
      const row = task as unknown as Fields;
      // By value: the cache keeps its own copies of written objects.
      const mine = written.filter((w) => w.id === task.id && w.place === place && replaceEqualDeep(w.after, row[w.field]) === w.after);
      return mine.length ? Object.fromEntries(mine.map((w) => [w.field, w.before])) : null;
    });
  };
}

/** What the edited task shows while its PATCH is in flight: the server's result, as far as this tab can know it. */
function editedFields(client: QueryClient, task: CachedTask, edit: TaskEdit, at: string): Fields {
  const { status, focus, archived, blockedReason, waitingOn, waitingReason, imageUrlsAdd, imageUrlsRemove, imageLabelsSet, replaceResults } = edit;
  const plain = Object.fromEntries(Object.entries(edit).filter(([field, value]) => PLAIN_FIELDS.has(field) && value !== undefined));
  const fields: Fields = {
    ...plain,
    ...movedFields(task, { status, archived }, at, { blockedReason, waitingOn, waitingReason }),
  };
  if (edit.labelsAdd || edit.labelsRemove) {
    fields.labels = applyLabelEdit(task.labels ?? [], { add: edit.labelsAdd ?? [], remove: edit.labelsRemove ?? [] });
  }
  if (Object.keys(plain).length > 0 || fields.labels) fields.updatedAt = at;
  if (edit.projectId !== undefined) {
    const p = client.getQueryData<AgentProject[]>(PROJECT_LIST_QUERY.queryKey)?.find((project) => project.id === edit.projectId);
    if (p) fields.project = { id: p.id, name: p.name, color: p.color, icon: p.icon };
    else if (edit.projectId === null) fields.project = null;
  }
  // An added image shows at once. Removing or relabeling waits for the
  // server, so a refused edit never hides or moves someone's attachment.
  // Grid rows only count images, so only an open task shows them.
  if (imageUrlsAdd && "imageUrls" in task) {
    const urls = applyTaskImageEdit(task.imageUrls ?? [], { add: imageUrlsAdd, remove: imageUrlsRemove });
    const { labels } = applyImageLabelsEdit(readImageLabels(task.imageLabels), urls,
      imageLabelsSet ? { set: imageLabelsSet, replaceResults: replaceResults === true } : undefined);
    fields.imageUrls = urls;
    if (labels) fields.imageLabels = labels;
  }
  if (clearsFocus(status ?? task.status)) {
    if (task.focusRank != null) Object.assign(fields, { focusRank: null, focusedAt: null });
  } else if (focus) {
    fields.focusRank = optimisticFocusRank(undefined, task.focusRank ?? null, focus);
  }
  return fields;
}

/** The focus places an edit changes across the whole board, when the board is loaded. */
function focusChanges(client: QueryClient, edit: TaskEdit, at: string): Map<string, Fields> {
  const rows = client.getQueryData<Grid>(TASKS_GRID_QUERY_KEY)?.tasks ?? [];
  const moved = applyMove(rows, edit.id, edit, at);
  const changes = new Map<string, Fields>();
  moved.forEach((t, i) => {
    if (t.focusRank !== rows[i].focusRank || t.id === edit.id) changes.set(t.id, { focusRank: t.focusRank, focusedAt: t.focusedAt });
  });
  return changes;
}

interface EditContext {
  at: string;
  undo: () => void;
  /** Refetches this edit cancelled; they run again once it settles. */
  cancelled: QueryKey[];
}

/** The task edit, apart from React so it is tested against a real QueryClient (taskEdits.test.ts). */
export function taskEditMutation(
  client: QueryClient,
  onError?: (edit: TaskEdit, message: string, error: Error) => void,
): MutationOptions<AgentTask, Error, TaskEdit, EditContext> {
  return {
    mutationKey: EDIT_KEY,
    // Report a failed request instead of holding it until the browser says it is online.
    networkMode: "always",
    mutationFn: ({ id, ...edit }) => {
      const patch = { ...edit };
      delete patch.shortId;
      return agentsApi.updateTask(id, patch);
    },
    onMutate: async (edit) => {
      // A read already in flight would put the old values back. A first load
      // has nothing to show yet, so it is left to finish.
      const reading = client.getQueryCache().findAll({ predicate: (q) =>
        q.state.fetchStatus === "fetching" && q.state.data !== undefined && CACHE_KEYS.some((key) => key[0] === q.queryKey[0]) });
      await Promise.all(reading.map((q) => client.cancelQueries({ queryKey: q.queryKey, exact: true })));
      const at = new Date().toISOString();
      const focus = focusChanges(client, edit, at);
      const undo = changeCachedTasks(client, (task) => task.id === edit.id
        ? { ...editedFields(client, task, edit, at), ...focus.get(task.id) }
        : focus.get(task.id) ?? null);
      return { at, undo, cancelled: reading.map((q) => q.queryKey) };
    },
    onSuccess: (saved, edit, { at }) => {
      // With another edit of this task still in flight, `saved` may lack it;
      // the last one to settle writes the server's task.
      if (client.isMutating({ mutationKey: EDIT_KEY, predicate: (m) => (m.state.variables as TaskEdit | undefined)?.id === edit.id }) > 1) return;
      changeCachedTasks(client, (task, place) => {
        if (task.id !== edit.id) return null;
        // Someone changed the card after this write, and a refetch already shows it.
        if (task.updatedAt !== at && task.updatedAt > saved.updatedAt) return null;
        // Grid rows carry fewer fields than the full task; keep the row's own shape.
        return place === "detail" ? { ...saved } : Object.fromEntries(Object.entries(saved).filter(([field]) =>
          field in task && !(field === "project" && saved.project?.id === task.project?.id)));
      });
      // Everything else follows from the task_changed event this write published.
    },
    onError: (error, edit, context) => {
      context?.undo();
      // A refused write publishes no event; whatever refused it may be news here.
      invalidateTaskQueries(client, new Set([edit.id]));
      onError?.(edit, error.message || "The task service rejected the change.", error);
    },
    onSettled: (_data, _error, _edit, context) => {
      for (const queryKey of context?.cancelled ?? []) void client.invalidateQueries({ queryKey, exact: true });
    },
  };
}

/** Whether an edit of this task is still being saved. */
export function isTaskEditPending(client: QueryClient, id: string): boolean {
  return client.isMutating({ mutationKey: EDIT_KEY, predicate: (m) => (m.state.variables as TaskEdit | undefined)?.id === id }) > 0;
}

/**
 * The one way the UI edits a task: the popup, project rows, board drags and
 * the focus and archive chips. Every open view shows the change at once, a
 * refusal puts back only that edit and reports why, and the server's
 * task_changed event refreshes the rest.
 */
export function useTaskMutation(onError?: (edit: TaskEdit, message: string, error: Error) => void) {
  return useMutation(taskEditMutation(useQueryClient(), onError));
}
