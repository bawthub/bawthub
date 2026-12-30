/**
 * Task status and priority: the values and the facts about them that the Hono
 * server and the UI share (TASK-1460). Pure data, no React, so the server can
 * import it. The UI adds its look (icon, color, badge) on top in
 * app/tasks/taskStatus.ts and app/tasks/taskPriority.ts; the server checks
 * these lists against Prisma's enums (server/lib/taskStatusValidation.ts).
 */

export const TASK_STATUSES = [
  "QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "REVIEW",
  "COMPLETED", "FAILED", "BUG", "CANCELLED", "DELETED", "BLOCKED", "WAITING", "NEEDS_USER",
] as const;

/**
 * TASK-2115: what a WAITING task waits on. RESTART/RELEASE are activation of
 * built work, DECISION is the user's call, EXTERNAL is anything outside the fleet.
 */
export const TASK_WAITING_ON = ["RESTART", "RELEASE", "DECISION", "EXTERNAL"] as const;

export type TaskWaitingOn = (typeof TASK_WAITING_ON)[number];

export const TASK_WAITING_ON_LABEL: Record<TaskWaitingOn, string> = {
  RESTART: "restart",
  RELEASE: "release",
  DECISION: "decision",
  EXTERNAL: "external",
};

export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface TaskStatusInfo {
  /** Human label shown in badges, pickers, lane headers and aria-labels. */
  label: string;
  /** Sort weight: workflow order. */
  order: number;
  /**
   * Lifecycle grouping used by the open/closed filters:
   *  - "open":   live work that still needs attention (incl. BUG, REVIEW, NEEDS_USER, BLOCKED)
   *  - "closed": terminal states
   *  - "hidden": tombstone (DELETED), never in a filter or the picker
   */
  group: "open" | "closed" | "hidden";
}

export const TASK_STATUS_INFO: Record<TaskStatus, TaskStatusInfo> = {
  QUEUED: { label: "Queued", order: 0, group: "open" },
  PLANNING: { label: "Planning", order: 1, group: "open" },
  REFINED: { label: "Refined", order: 2, group: "open" },
  IN_PROGRESS: { label: "In Progress", order: 3, group: "open" },
  // TASK-2115: built work parked on a restart, release, decision or outside
  // event. Shown in the In Progress column; doesn't count toward a bot's WIP.
  WAITING: { label: "Waiting", order: 3.5, group: "open" },
  // TASK-4685: finished work its coordinator checks. It never needs the user.
  REVIEW: { label: "Review", order: 4, group: "open" },
  // The only status that means the user is needed; checkLinks say where and for what.
  NEEDS_USER: { label: "Needs you", order: 4.5, group: "open" },
  // TASK-1368: the only gate between a task and COMPLETED: open work waiting
  // on something only a person can do or decide (blockedReason says what).
  BLOCKED: { label: "Blocked", order: 5, group: "open" },
  COMPLETED: { label: "Completed", order: 6, group: "closed" },
  FAILED: { label: "Failed", order: 7, group: "closed" },
  // BUG is human-locked (agents are blocked from moving OUT server-side) and
  // counts as OPEN: it needs a human's attention, not a terminal state.
  BUG: { label: "Bug", order: 8, group: "open" },
  CANCELLED: { label: "Cancelled", order: 9, group: "closed" },
  // Soft-deleted tasks are filtered out of normal lists.
  DELETED: { label: "Deleted", order: 10, group: "hidden" },
};

/** Priorities, most urgent first: the index is the sort order. */
export const TASK_PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"] as const;

export type TaskPriority = (typeof TASK_PRIORITIES)[number];

/** Sort weight, most urgent first; anything unknown sorts last. */
export function priorityOrder(priority: string): number {
  const i = (TASK_PRIORITIES as readonly string[]).indexOf(priority);
  return i < 0 ? TASK_PRIORITIES.length : i;
}
