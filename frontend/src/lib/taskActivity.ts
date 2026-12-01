import type { TaskStatus } from "./taskStatuses";

/** Shared activity wire shape; safe for server projections and client history. */
export interface AgentActivity {
  id: string;
  type: string;
  actorType: string;
  actorId: string | null;
  taskId: string | null;
  projectId: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
  task?: { id: string; shortId: string; title: string; status: TaskStatus } | null;
  project?: { id: string; name: string; color: string } | null;
  eventCount?: number;
}
