import type { TaskStatus } from "./taskStatuses";

export const TASK_HOME_QUERY_KEY = ["home-task-activity"] as const;
export const TASK_HOME_PAGE_SIZE = 3;
export const HOME_BOARD_HREF = "/tasks/board?view=kanban&updated=all";

export interface HomeTask {
  id: string;
  shortId: string;
  title: string;
  status: TaskStatus;
  updatedAt: string;
  focused: boolean;
  summary: string;
  summaryLabel: "Blocker" | "Waiting" | "Outcome" | "Update" | "Goal" | null;
}

export interface TaskHomeReply {
  counts: { doing: number; "needs-you": number; blocked: number };
  tasks: HomeTask[];
}
