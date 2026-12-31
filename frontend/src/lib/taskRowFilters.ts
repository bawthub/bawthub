// Project / agent / priority filters over task rows, shared by All Tasks, the
// board page and GET /api/tasks/board (TASK-1460). "all" means unfiltered; project
// also takes "none" (no project). Pure, so the views filter the same way and it is
// unit-tested.

import { hasLabel } from "./taskLabels";

/** The row fields the filters read. */
export interface FilterableTaskRow {
  agentBotId?: string | null;
  priority: string;
  project?: { id: string; name: string } | null;
  status?: string;
  waitingOn?: string | null;
  labels?: readonly string[];
}

export interface TaskRowFilters {
  /** Project id, "none" for tasks without a project, or "all". */
  project: string;
  /** Assigned bot slug, or "all". */
  bot: string;
  /** TaskPriority, or "all". */
  priority: string;
  /** TASK-2115: a TaskWaitingOn kind (only WAITING tasks of that kind), or "all"/absent. */
  waiting?: string;
  /** TASK-4931: a label the task has; empty/absent = any. Any word can be a label, "all" too. */
  label?: string;
}

export const ALL_TASK_ROWS: TaskRowFilters = { project: "all", bot: "all", priority: "all" };

export function matchesTaskRowFilters(row: FilterableTaskRow, filters: TaskRowFilters): boolean {
  if (filters.project === "none" ? !!row.project : filters.project !== "all" && row.project?.id !== filters.project) {
    return false;
  }
  if (filters.bot !== "all" && row.agentBotId !== filters.bot) return false;
  if (filters.priority !== "all" && row.priority !== filters.priority) return false;
  if (filters.waiting && filters.waiting !== "all" && (row.status !== "WAITING" || row.waitingOn !== filters.waiting)) return false;
  if (filters.label && !hasLabel(row, filters.label)) return false;
  return true;
}

/** How many of the filters are narrowing the rows. */
export function activeTaskRowFilterCount(filters: TaskRowFilters): number {
  return Number(filters.project !== "all") + Number(filters.bot !== "all") + Number(filters.priority !== "all")
    + Number(!!filters.waiting && filters.waiting !== "all") + Number(!!filters.label);
}

/** Project select options: all, none, then each project the rows use, by name. */
export function projectFilterOptions(rows: readonly FilterableTaskRow[]): { value: string; label: string }[] {
  const projects = new Map<string, string>();
  for (const row of rows) if (row.project) projects.set(row.project.id, row.project.name);
  return [
    { value: "all", label: "All projects" },
    { value: "none", label: "No project" },
    ...[...projects.entries()]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([value, label]) => ({ value, label })),
  ];
}
