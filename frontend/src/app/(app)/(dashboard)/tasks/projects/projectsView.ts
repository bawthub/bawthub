"use client";

// The Projects page's view state (TASK-2010). Its options live in the Tasks
// section bar, which the layout renders, so the bar and the page share this
// store instead of the page's local state. Each option keeps the localStorage
// key it had, so a saved view carries over.

import { create } from "zustand";
import { agentsApi } from "@/app/tasks/api";

export type StatusFilter = "open" | "closed" | "all";
export type TaskSortMode = "manual" | "recent";
export type TaskViewMode = "cards" | "grid";

export const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

const KEYS = { status: "agents-status-filter", sort: "agents-task-sort", view: "tasks-view-mode" } as const;

function read<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return allowed.includes(raw as T) ? (raw as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Blocked storage: the choice lasts for this visit.
  }
}

interface ProjectsViewState {
  status: StatusFilter;
  sort: TaskSortMode;
  view: TaskViewMode;
  query: string;
  /** Bumped when the page clears the search itself, so the bar's box empties too. */
  clearCount: number;
  /** Bumped when the user picks a status, so the page drops a deep link's exemption. */
  statusPicks: number;
  createProjectOpen: boolean;
  /** Picked from the bar. */
  pickStatus: (status: StatusFilter) => void;
  /** Set by the page (e.g. opening a review task shows all). */
  setStatus: (status: StatusFilter) => void;
  setSort: (sort: TaskSortMode) => void;
  setView: (view: TaskViewMode) => void;
  setQuery: (query: string) => void;
  clearQuery: () => void;
  setCreateProjectOpen: (open: boolean) => void;
}

export const useProjectsView = create<ProjectsViewState>((set) => ({
  status: read(KEYS.status, ["open", "closed", "all"], "open"),
  sort: read(KEYS.sort, ["manual", "recent"], "manual"),
  view: read(KEYS.view, ["cards", "grid"], "grid"),
  query: "",
  clearCount: 0,
  statusPicks: 0,
  createProjectOpen: false,
  pickStatus: (status) => {
    save(KEYS.status, status);
    set((s) => ({ status, statusPicks: s.statusPicks + 1 }));
  },
  setStatus: (status) => {
    save(KEYS.status, status);
    set({ status });
  },
  setSort: (sort) => {
    save(KEYS.sort, sort);
    set({ sort });
  },
  setView: (view) => {
    save(KEYS.view, view);
    set({ view });
  },
  setQuery: (query) => set({ query }),
  clearQuery: () => set((s) => (s.query ? { query: "", clearCount: s.clearCount + 1 } : s)),
  setCreateProjectOpen: (createProjectOpen) => set({ createProjectOpen }),
}));

/** The page's two lists; the bar reads the same cached queries for its counts. */
export const PROJECTS_QUERY = {
  queryKey: ["agent-projects-detail"],
  queryFn: () => agentsApi.listProjects({ detail: true }),
  staleTime: 5_000,
  refetchOnMount: "always" as const,
  refetchOnWindowFocus: true,
};

/** The server defaults to 50 rows (closed ones included), and the open/closed
 *  filter, search and Pending review count all run client-side, so fetch
 *  enough rows to cover the whole unassigned set. */
export const UNASSIGNED_LIMIT = 1000;

/** Unassigned heading; flags when the server holds more rows than were loaded. */
export function unassignedHeading(visible: number, loaded: number, total: number | undefined): string {
  if (total !== undefined && total > loaded) return `Unassigned Tasks (${visible}, first ${loaded} of ${total} loaded)`;
  return `Unassigned Tasks (${visible})`;
}

export const UNASSIGNED_QUERY = {
  queryKey: ["agent-tasks-unassigned"],
  queryFn: () => agentsApi.listTasks({ projectId: "none" as never, limit: UNASSIGNED_LIMIT }),
  staleTime: 5_000,
  refetchOnMount: "always" as const,
  refetchOnWindowFocus: true,
};
