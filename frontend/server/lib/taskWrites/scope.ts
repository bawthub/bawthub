/**
 * What every task write operation runs against: the handler's one open
 * transaction, the actor its audits name, and the collector of what it
 * changed (published after commit). Private to the task write handler.
 */

import type { Prisma } from "@prisma/client";
import type { ActivityInput, Actor } from "../agentActivity";

/** Content-affecting write kinds (embeddable title/description/response changed). */
export type TaskWriteOp = "create" | "update" | "regenerate" | "delete";

/** A committed content write, as afterTaskWrite hooks receive it. */
export interface TaskWriteEvent {
  taskId: string;
  projectId: string | null;
  op: TaskWriteOp;
}

/** An audit row before the scope's actor is filled in. */
export type ScopedActivity = Omit<ActivityInput, "actorType" | "actorId">;

export interface WriteScope {
  /** The open transaction; throws once the run has finished. */
  readonly tx: Prisma.TransactionClient;
  readonly actor: Actor;
  /** Record that these tasks' rows (or their steps, edges or audit) changed. */
  touch(...taskIds: string[]): void;
  /** Record a content write for the afterTaskWrite hooks; also touches the task. */
  content(event: TaskWriteEvent): void;
  /** Write audit rows naming the scope's actor, in this transaction, in the order given; touches their tasks. */
  record(...activities: ScopedActivity[]): Promise<void>;
}
