// Single source of truth for task-status presentation.
//
// Every status-derived value the tasks UI needs — label, icon, badge palette,
// sort weight, open/closed grouping, and the user-pickable list — is DERIVED
// from the one STATUS_META table below. Adding a new status is a single row;
// nothing else in the UI needs to change. Do NOT re-inline any of these maps
// into a component (that duplication is exactly what this module replaces).

import {
  Circle,
  Sparkles,
  CircleCheckBig,
  Loader2,
  Eye,
  ListChecks,
  CheckCircle2,
  XCircle,
  Bug,
  Ban,
  Trash2,
  OctagonAlert,
  Hourglass,
  type LucideIcon,
} from "lucide-react";
import { TASK_STATUS_INFO, type TaskStatus, type TaskStatusInfo } from "@/lib/taskStatuses";

/** A status's shared facts (label, order, group: lib/taskStatuses) plus its look. */
export interface TaskStatusMeta extends TaskStatusInfo {
  /** Lucide icon component for the status. */
  icon: LucideIcon;
  /** Icon text color class. */
  color: string;
  /** Whether the icon should spin (in-progress spinner). */
  spin?: boolean;
  /** Badge pill className (bg + border + text). */
  badge: string;
}

type StatusLook = Omit<TaskStatusMeta, keyof TaskStatusInfo>;

const STATUS_LOOK: Record<TaskStatus, StatusLook> = {
  QUEUED: { icon: Circle, color: "text-white/50", badge: "bg-white/5 border-white/10 text-white/45" },
  PLANNING: { icon: Sparkles, color: "text-violet-400", spin: false, badge: "bg-violet-500/10 border-violet-400/20 text-violet-300" },
  REFINED: { icon: CircleCheckBig, color: "text-teal-400", badge: "bg-teal-500/10 border-teal-400/20 text-teal-300" },
  IN_PROGRESS: { icon: Loader2, color: "text-blue-400", spin: true, badge: "bg-blue-500/15 border-blue-400/25 text-blue-300" },
  WAITING: { icon: Hourglass, color: "text-sky-300", badge: "bg-sky-500/10 border-sky-300/25 text-sky-200" },
  REVIEW: { icon: ListChecks, color: "text-sky-200", badge: "bg-sky-400/10 border-sky-300/25 text-sky-200" },
  // Amber with the eye means the user is needed; Look at uses the same pair.
  NEEDS_USER: { icon: Eye, color: "text-amber-400", badge: "bg-amber-500/10 border-amber-400/20 text-amber-300" },
  BLOCKED: { icon: OctagonAlert, color: "text-orange-400", badge: "bg-orange-500/15 border-orange-400/30 text-orange-300" },
  COMPLETED: { icon: CheckCircle2, color: "text-emerald-400", badge: "bg-emerald-500/10 border-emerald-400/20 text-emerald-400" },
  FAILED: { icon: XCircle, color: "text-red-400", badge: "bg-red-500/10 border-red-400/20 text-red-400" },
  BUG: { icon: Bug, color: "text-rose-400", badge: "bg-rose-500/10 border-rose-400/20 text-rose-300" },
  CANCELLED: { icon: Ban, color: "text-white/40", badge: "bg-white/5 border-white/8 text-white/30" },
  // The badge is a safety fallback for stale clients / direct-URL access to the tombstone.
  DELETED: { icon: Trash2, color: "text-red-400/60", badge: "bg-red-500/5 border-red-400/15 text-red-300/60" },
};

export const STATUS_META = Object.fromEntries(
  (Object.keys(TASK_STATUS_INFO) as TaskStatus[]).map((s) => [s, { ...TASK_STATUS_INFO[s], ...STATUS_LOOK[s] }]),
) as Record<TaskStatus, TaskStatusMeta>;

/** All statuses in workflow order. */
const ORDERED = (Object.keys(STATUS_META) as TaskStatus[]).sort(
  (a, b) => STATUS_META[a].order - STATUS_META[b].order,
);

export function taskStatusLabel(status: TaskStatus): string {
  return STATUS_META[status]?.label ?? status;
}

export const STATUS_BADGE_STYLES = Object.fromEntries(
  ORDERED.map((s) => [s, STATUS_META[s].badge]),
) as Record<TaskStatus, string>;

export const STATUS_ORDER = Object.fromEntries(
  ORDERED.map((s) => [s, STATUS_META[s].order]),
) as Record<TaskStatus, number>;

// User-selectable statuses in workflow order. DELETED is a soft-delete
// tombstone (group "hidden"), never user-selectable. BUG is human-only by
// policy: agents are blocked from moving a task OUT of BUG server-side, but a
// human can set/clear it in the picker.
export const PICKABLE_STATUSES: TaskStatus[] = ORDERED.filter(
  (s) => STATUS_META[s].group !== "hidden",
);

export const OPEN_STATUSES = new Set<TaskStatus>(
  ORDERED.filter((s) => STATUS_META[s].group === "open"),
);

export const CLOSED_STATUSES = new Set<TaskStatus>(
  ORDERED.filter((s) => STATUS_META[s].group === "closed"),
);

/** How many tasks are in each status, workflow order, empty ones left out: a project's chips. */
export function countByStatus(tasks: readonly { status: TaskStatus }[]): { status: TaskStatus; count: number }[] {
  return PICKABLE_STATUSES
    .map((status) => ({ status, count: tasks.filter((task) => task.status === status).length }))
    .filter(({ count }) => count > 0);
}
