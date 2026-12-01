import type { TaskStatus } from "./taskStatuses";

export const CAMPUS_NOTES_LIMIT = 40;
export const CAMPUS_COMPACT_NOTES = 2;
export const CAMPUS_CHANGED_LIMIT = 24;
export const CAMPUS_AUDIT_WINDOW_MS = 10_000;

export interface CampusNote {
  id: string;
  shortId: string;
  title: string;
  status: TaskStatus;
  updatedAt: string;
}

export interface CampusTaskTell {
  id: string;
  taskId: string;
  actor: string;
  kind: "create" | "update" | "close";
}

export interface CampusTaskSnapshot {
  sampledAt: number;
  notes: CampusNote[];
  tells: CampusTaskTell[];
}
