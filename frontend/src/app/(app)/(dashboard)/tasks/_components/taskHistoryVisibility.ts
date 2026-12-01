import type { AgentTask } from "@/app/tasks/api";
import { TASK_STATUS_INFO } from "@/lib/taskStatuses";

/** Closed/archived tasks lead with the result, not their retained audit trail. */
export function taskHistoryStartsCollapsed(task: Pick<AgentTask, "status" | "archivedAt">): boolean {
  return TASK_STATUS_INFO[task.status]?.group === "closed" || Boolean(task.archivedAt);
}
