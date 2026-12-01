import type { TaskStatus } from "./taskStatuses";

/** Minimal task fields shared by the authenticated action-card route and UI. */
export interface BotActionTask {
  id: string;
  shortId: string;
  title: string;
  status: TaskStatus;
}

export interface BotActionTasks {
  current: BotActionTask | null;
  turnLinkAvailable: boolean;
  assigned: BotActionTask[];
}
