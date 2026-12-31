import { useEffect, useState } from "react";
import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query";
import type { AgentTask } from "@/app/tasks/api";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { failureInWords } from "@/lib/requestError";
import { parseLabelQuery } from "@/lib/taskLabels";

/**
 * One row of GET /api/tasks/grid (server/lib/taskGridRows.ts). It carries
 * counts instead of steps, dependencies and images. `description` and
 * `response` are short excerpts (TASK-1346); the task popup fetches the full
 * text, and search uses useTaskTextMatches.
 */
export interface AllTasksRow extends Omit<AgentTask,
  "steps" | "project" | "dependsOn" | "dependedOnBy" | "imageUrls" | "imageLabels" | "specArtifacts" | "dispatchDelivery"> {
  project: (NonNullable<AgentTask["project"]> & {
    agentBotId?: string | null;
    createdAt?: string;
    updatedAt?: string;
  }) | null;
  /** Latest transition into the current status, when audit history is available. */
  statusSince?: string | null;
  stepsTotal: number;
  stepsDone: number;
  dependsOnIds: string[];
  dependedOnByCount: number;
  activitiesCount: number;
  uploadsCount: number;
  imageCount: number;
}

/**
 * Cache key for the grid rows. After the first load, task_changed events
 * write the changed rows into it (applyGridChanges); nothing refetches it for
 * an ordinary edit.
 */
export const TASKS_GRID_QUERY_KEY = ["tasks-grid"] as const;
/** Root of the full-text lookups below, which only the server can answer again. */
export const TASKS_TEXT_QUERY_KEY = [...TASKS_GRID_QUERY_KEY, "text"] as const;

export interface TasksGrid {
  tasks: AllTasksRow[];
  total: number;
  /** Database clock (epoch ms) just before the server read the rows. */
  at: number;
}

/** The rows one task_changed event carries: `ids` changed, and an id without a row is deleted. */
export interface GridChange {
  ids: readonly string[];
  rows: readonly AllTasksRow[];
  /** Database clock when the rows were read, comparable with TasksGrid.at. */
  at: number;
}

/** Each streamed task's newest row (null = deleted), so a slower full read can't undo it. */
type StreamedRows = Map<string, { row: AllTasksRow | null; at: number }>;
const streamedRows = new WeakMap<QueryClient, StreamedRows>();

/**
 * `grid` with the changed rows replaced, added or removed, most recently updated first as the server sends it.
 * Another BawtHub on the same database can be an older version whose rows have no
 * labels (TASK-4931); such a row says nothing about them, so the card keeps its own.
 */
function withRows(grid: TasksGrid, changed: StreamedRows): TasksGrid {
  if (changed.size === 0) return grid;
  const labels = new Map(grid.tasks.map((t) => [t.id, t.labels]));
  const tasks = grid.tasks.filter((t) => !changed.has(t.id));
  for (const { row } of changed.values()) if (row) tasks.push(row.labels ? row : { ...row, labels: labels.get(row.id) ?? [] });
  tasks.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return { ...grid, tasks, total: tasks.length };
}

/**
 * Write streamed rows into the grid. Events can arrive out of order or after
 * a newer full read, so a row only replaces one read before it.
 */
export function applyGridChanges(client: QueryClient, changes: readonly GridChange[]): void {
  let streamed = streamedRows.get(client);
  if (!streamed) streamedRows.set(client, streamed = new Map());
  const newer: StreamedRows = new Map();
  for (const { ids, rows, at } of changes) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of ids) {
      if ((streamed.get(id)?.at ?? 0) >= at) continue;
      const entry = { row: byId.get(id) ?? null, at };
      streamed.set(id, entry);
      newer.set(id, entry);
    }
  }
  // Some rows are newer; the list as a whole is no fresher. A reload it was
  // already due (after a reconnect, say) still has to happen.
  const before = client.getQueryState(TASKS_GRID_QUERY_KEY);
  const due = before?.isInvalidated;
  client.setQueryData<TasksGrid>(TASKS_GRID_QUERY_KEY, (grid) =>
    grid && withRows(grid, new Map([...newer].filter(([, entry]) => entry.at > grid.at))),
  { updatedAt: before?.dataUpdatedAt });
  if (due) client.getQueryCache().find({ queryKey: TASKS_GRID_QUERY_KEY, exact: true })?.invalidate();
}

/** A full read, with any row streamed since the server read it kept on top. */
export function reconcileGrid(client: QueryClient, grid: TasksGrid): TasksGrid {
  const streamed = streamedRows.get(client);
  if (!streamed) return grid;
  for (const [id, { at }] of streamed) if (at <= grid.at) streamed.delete(id);
  return withRows(grid, streamed);
}

/**
 * Streamed rows keep the grid current and a reconnect marks it stale, so
 * reopening a page doesn't download every task again (TASK-4362).
 */
export const TASKS_GRID_QUERY = queryOptions<TasksGrid>({
  queryKey: TASKS_GRID_QUERY_KEY,
  staleTime: Infinity,
  queryFn: async ({ client }) => {
    const r = await fetch("/api/tasks/grid", { cache: "no-store" });
    // The title All Tasks and the Board show, so the pop-up can tell they said it.
    if (!r.ok) throw failureInWords(r, new Error("Couldn’t load tasks"));
    return reconcileGrid(client, await r.json());
  },
});

/** Every task as a grid row. Shared by All Tasks, the Board and Projects. */
export function useTasksGrid() {
  return useQuery(TASKS_GRID_QUERY);
}

/** Shortest search the server text lookup answers (mirrors the route). */
export const TEXT_SEARCH_MIN_CHARS = 2;

/** Where the full-text lookup for the current query stands. */
export type TaskTextSearchState = "off" | "pending" | "error" | "ready";

export interface TaskTextMatches {
  /** Ids whose full text matches the current query; only set when `state` is "ready". */
  matches: ReadonlySet<string> | undefined;
  state: TaskTextSearchState;
  retry: () => void;
}

/**
 * Ids of tasks whose full description or response contains `query`
 * (TASK-1346). Grid rows hold only excerpts of those fields, so the All Tasks
 * search unions these with its local match. Matches belong to the exact
 * current query: while a new query is debouncing or loading, or its lookup
 * failed, there are none and `state` says so, so the page can tell the user
 * the results are incomplete instead of passing them off as final.
 */
export function useTaskTextMatches(query: string): TaskTextMatches {
  // The page matches `label:` terms on its own rows; only words need the server.
  const trimmed = parseLabelQuery(query).text.trim().toLowerCase();
  const [debounced, setDebounced] = useState(trimmed);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(trimmed), 250);
    return () => clearTimeout(timer);
  }, [trimmed]);
  const enabled = debounced.length >= TEXT_SEARCH_MIN_CHARS;
  const { data, isError, refetch } = useQuery({
    queryKey: [...TASKS_TEXT_QUERY_KEY, debounced],
    enabled,
    queryFn: async () => {
      const r = await fetch(`/api/tasks/grid/search?q=${encodeURIComponent(debounced)}`, failureShownByCaller({ cache: "no-store" }));
      if (!r.ok) throw new Error("Task search failed");
      const body = (await r.json()) as { ids: string[] };
      return new Set(body.ids);
    },
  });
  const retry = () => void refetch();
  return { ...textMatchState(trimmed, debounced, data, isError), retry };
}

/** The hook's answer for one render (pure, for tests). */
export function textMatchState(
  current: string,
  looked: string,
  data: ReadonlySet<string> | undefined,
  isError: boolean,
): { matches: ReadonlySet<string> | undefined; state: TaskTextSearchState } {
  if (current.length < TEXT_SEARCH_MIN_CHARS) return { matches: undefined, state: "off" };
  if (looked !== current) return { matches: undefined, state: "pending" };
  // A failed refresh keeps the last good matches but still reports the error
  // (and its Retry) rather than passing stale ids off as current.
  if (isError) return { matches: data, state: "error" };
  if (data) return { matches: data, state: "ready" };
  return { matches: undefined, state: "pending" };
}
