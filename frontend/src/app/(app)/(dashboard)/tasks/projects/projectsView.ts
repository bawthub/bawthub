"use client";

// The Projects page's view state (TASK-2010). Its options live in the Tasks
// section bar, which the layout renders, so the bar and the page share this
// store instead of the page's local state. Each option is kept in this browser.

import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { choiceFormat, readDevicePreference, writeDevicePreference } from "@/app/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { PROJECT_LIST_QUERY, type AgentProject, type TaskDependencySummary } from "@/app/tasks/api";
import { useTasksGrid, type AllTasksRow } from "../_components/useTasksGrid";

export type StatusFilter = "open" | "closed" | "all";
export type TaskSortMode = "manual" | "recent";
export type TaskViewMode = "cards" | "grid";

export const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

const STATUS = choiceFormat<StatusFilter>(["open", "closed", "all"], "open");
const SORT = choiceFormat<TaskSortMode>(["manual", "recent"], "manual");
const VIEW = choiceFormat<TaskViewMode>(["cards", "grid"], "grid");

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
  status: STATUS.read(readDevicePreference(DEVICE_PREF_KEYS.projectsStatus)),
  sort: SORT.read(readDevicePreference(DEVICE_PREF_KEYS.projectsSort)),
  view: VIEW.read(readDevicePreference(DEVICE_PREF_KEYS.projectsView)),
  query: "",
  clearCount: 0,
  statusPicks: 0,
  createProjectOpen: false,
  pickStatus: (status) => {
    writeDevicePreference(DEVICE_PREF_KEYS.projectsStatus, status);
    set((s) => ({ status, statusPicks: s.statusPicks + 1 }));
  },
  setStatus: (status) => {
    writeDevicePreference(DEVICE_PREF_KEYS.projectsStatus, status);
    set({ status });
  },
  setSort: (sort) => {
    writeDevicePreference(DEVICE_PREF_KEYS.projectsSort, sort);
    set({ sort });
  },
  setView: (view) => {
    writeDevicePreference(DEVICE_PREF_KEYS.projectsView, view);
    set({ view });
  },
  setQuery: (query) => set({ query }),
  clearQuery: () => set((s) => (s.query ? { query: "", clearCount: s.clearCount + 1 } : s)),
  setCreateProjectOpen: (createProjectOpen) => set({ createProjectOpen }),
}));

/** Unassigned tasks the page shows: the most recently updated. */
export const UNASSIGNED_LIMIT = 1000;

/** Unassigned heading; says when there are more than the page shows. */
export function unassignedHeading(visible: number, loaded: number, total: number | undefined): string {
  if (total !== undefined && total > loaded) return `Unassigned Tasks (${visible}, latest ${loaded} of ${total})`;
  return `Unassigned Tasks (${visible})`;
}

/** A grid row with its dependencies looked up. */
export interface ProjectTask extends AllTasksRow {
  dependsOn: TaskDependencySummary[];
  /** The full description or response matches the search; the row holds only excerpts. */
  textMatch: boolean;
}

export interface ProjectWithTasks extends AgentProject {
  tasks: ProjectTask[];
}

/**
 * The grid's rows under their projects: projects by latest activity, each
 * one's tasks in manual order, and tasks without a project most recently
 * updated first.
 */
export function groupProjectTasks(
  projects: readonly AgentProject[],
  rows: readonly AllTasksRow[],
  textMatches?: ReadonlySet<string>,
): { projects: ProjectWithTasks[]; unassigned: ProjectTask[] } {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byProject = new Map<string, ProjectTask[]>(projects.map((p) => [p.id, []]));
  const unassigned: ProjectTask[] = [];
  for (const row of rows) {
    const task: ProjectTask = {
      ...row,
      dependsOn: row.dependsOnIds.flatMap((id) => {
        const dep = byId.get(id);
        return dep ? [{ id: dep.id, shortId: dep.shortId, title: dep.title, status: dep.status }] : [];
      }),
      textMatch: textMatches?.has(row.id) ?? false,
    };
    if (row.projectId === null) unassigned.push(task);
    else byProject.get(row.projectId)?.push(task);
  }
  // A task write also moves its project to the top, without a project event.
  const activity = (p: ProjectWithTasks) => p.tasks.reduce((at, t) => (t.updatedAt > at ? t.updatedAt : at), p.updatedAt);
  return {
    projects: projects
      .map((p) => {
        const tasks = byProject.get(p.id)!.sort((a, b) => a.position - b.position || b.createdAt.localeCompare(a.createdAt));
        return { ...p, tasks, _count: { tasks: tasks.length } };
      })
      .sort((a, b) => activity(b).localeCompare(activity(a))),
    unassigned,
  };
}

/** The page's projects and tasks; the bar reads the same cached queries for its counts. */
export function useProjectTasks(textMatches?: ReadonlySet<string>) {
  const list = useQuery(PROJECT_LIST_QUERY);
  const grid = useTasksGrid();
  const grouped = useMemo(
    () => groupProjectTasks(list.data ?? [], grid.data?.tasks ?? [], textMatches),
    [list.data, grid.data, textMatches],
  );
  const { refetch: refetchList } = list;
  const { refetch: refetchGrid } = grid;
  const refresh = useCallback(() => Promise.all([refetchList(), refetchGrid()]), [refetchList, refetchGrid]);
  return {
    ...grouped,
    isLoading: list.isLoading || grid.isLoading,
    /** Set only when a first load failed: with earlier data on screen, that data stays. */
    error: (list.isLoadingError ? list.error : null) ?? (grid.isLoadingError ? grid.error : null),
    isFetching: list.isFetching || grid.isFetching,
    refresh,
  };
}
