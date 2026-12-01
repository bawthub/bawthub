import type { AgentTask } from "@/app/tasks/api";

/**
 * Finished work (completed, cancelled or archived) shows the bot dispatch
 * controls behind a "Run again" disclosure instead of as primary content:
 * re-running a closed task is rare, and Execute on an archived task is a
 * footgun. FAILED stays expanded because re-running it is the usual next step.
 */
export function dispatchStartsCollapsed(task: Pick<AgentTask, "status" | "archivedAt">): boolean {
  return task.status === "COMPLETED" || task.status === "CANCELLED" || Boolean(task.archivedAt);
}
