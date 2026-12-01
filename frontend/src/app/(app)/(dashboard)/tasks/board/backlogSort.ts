/**
 * TASK-1401: the Backlog drawer's own order, picked in the drawer. Priority
 * (the default) is the board's urgency order: highest priority first, then
 * the most recently updated. Newest and Oldest go by when the task was
 * created; Project groups by project name, most urgent first within one.
 */

import { priorityOrder } from "@/lib/taskStatuses";

export const BACKLOG_SORTS = [
  { id: "priority", label: "Priority" },
  { id: "newest", label: "Newest" },
  { id: "oldest", label: "Oldest" },
  { id: "project", label: "Project" },
] as const;

export type BacklogSort = (typeof BACKLOG_SORTS)[number]["id"];

export interface BacklogSortRow {
  priority?: string | null;
  createdAt: string;
  updatedAt: string;
  project?: { name: string } | null;
}

const ms = (iso: string) => Date.parse(iso) || 0;

function urgency(a: BacklogSortRow, b: BacklogSortRow) {
  return priorityOrder(a.priority ?? "") - priorityOrder(b.priority ?? "") || ms(b.updatedAt) - ms(a.updatedAt);
}

/** A sorted copy; the input (the board's laid-out lane) is left as is. */
export function sortBacklog<T extends BacklogSortRow>(items: readonly T[], sort: BacklogSort): T[] {
  const list = [...items];
  switch (sort) {
    case "newest":
      return list.sort((a, b) => ms(b.createdAt) - ms(a.createdAt));
    case "oldest":
      return list.sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
    case "project":
      // Tasks without a project go last.
      return list.sort((a, b) => {
        const pa = a.project?.name;
        const pb = b.project?.name;
        if (pa !== pb) return pa === undefined ? 1 : pb === undefined ? -1 : pa.localeCompare(pb);
        return urgency(a, b);
      });
    default:
      return list.sort(urgency);
  }
}
