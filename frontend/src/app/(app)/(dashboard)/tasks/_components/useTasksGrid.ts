import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AgentTask } from "@/app/tasks/api";

/**
 * One row of GET /api/tasks/grid (server/lib/taskGridRows.ts). The route
 * strips the steps array and sends counts instead, so `steps` is not on the
 * row. `description` and `response` are short excerpts (TASK-1346); the task
 * popup fetches the full text, and search uses useTaskTextMatches.
 */
export interface AllTasksRow extends Omit<AgentTask, "steps" | "project"> {
  project: (NonNullable<AgentTask["project"]> & {
    agentBotId?: string | null;
    createdAt?: string;
    updatedAt?: string;
  }) | null;
  /** Latest transition into the current status, when audit history is available. */
  statusSince?: string | null;
  stepsTotal: number;
  stepsDone: number;
  dependsOnCount: number;
  dependedOnByCount: number;
  activitiesCount: number;
  uploadsCount: number;
  imageCount: number;
  url: string;
}

/** Cache key for the grid rows; TaskModal invalidates it after edits. */
export const TASKS_GRID_QUERY_KEY = ["tasks-grid"] as const;

/** Every task as a grid row. Shared by All Tasks and the Board. */
export function useTasksGrid() {
  return useQuery<{ tasks: AllTasksRow[]; total: number }>({
    queryKey: TASKS_GRID_QUERY_KEY,
    queryFn: async () => {
      const r = await fetch("/api/tasks/grid", { cache: "no-store" });
      if (!r.ok) throw new Error("Failed to load tasks");
      return r.json();
    },
  });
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
  const trimmed = query.trim().toLowerCase();
  const [debounced, setDebounced] = useState(trimmed);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(trimmed), 250);
    return () => clearTimeout(timer);
  }, [trimmed]);
  const enabled = debounced.length >= TEXT_SEARCH_MIN_CHARS;
  const { data, isError, refetch } = useQuery({
    queryKey: [...TASKS_GRID_QUERY_KEY, "text", debounced],
    enabled,
    queryFn: async () => {
      const r = await fetch(`/api/tasks/grid/search?q=${encodeURIComponent(debounced)}`, { cache: "no-store" });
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
