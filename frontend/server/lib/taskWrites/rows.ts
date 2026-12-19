/**
 * The task write handler's only Prisma writes to AgentTask rows. Every update
 * applies the status invariants (applyTaskStatusInvariants): leaving BLOCKED
 * clears blockedReason, finishing clears focus, and any status that cannot be
 * archived clears archivedAt. There is no other enforcement point, so no other
 * code may write AgentTask (taskWriteGuard.test.ts).
 */

import type { Prisma, TaskStatus } from "@prisma/client";
import { applyTaskStatusInvariants } from "../taskStatusValidation";
import type { WriteScope } from "./scope";

/** What one task row update may write (relation or scalar foreign keys). */
export type TaskRowData = Prisma.AgentTaskUpdateArgs["data"];

/** Update one task row, invariants applied. Empty data writes nothing (updatedAt stays). Touches the task. */
export async function updateTaskRow(s: WriteScope, taskId: string, data: TaskRowData): Promise<void> {
  // Only a dispatch claim may install an identity. Explicit lifecycle,
  // response or assignee writes invalidate it atomically with that edit.
  // Assignees are scalar agentBotId values in this schema (including set/null).
  // Empty, focus and position writes, and raw embedding maintenance, retain it.
  const invalidatesClaim = data.status !== undefined || data.response !== undefined || data.agentBotId !== undefined;
  const next = invalidatesClaim && data.dispatchClaimId === undefined
    ? { ...data, dispatchClaimId: null } : data;
  await s.tx.agentTask.update({ where: { id: taskId }, data: applyTaskStatusInvariants(next) });
  s.touch(taskId);
}

/**
 * Bot deletion: unassign one card only while it still has this owner and
 * status (a card reassigned meanwhile is left alone), invariants applied.
 * Runs in the caller's transaction, outside a handler run. Returns rows moved.
 */
export async function unassignDeletedBotCard(
  tx: Prisma.TransactionClient,
  guard: { id: string; agentBotId: string; status: TaskStatus },
  data: TaskRowData,
): Promise<number> {
  const { count } = await tx.agentTask.updateMany({
    where: guard,
    data: applyTaskStatusInvariants({ ...data, dispatchClaimId: null }) as Prisma.AgentTaskUpdateManyArgs["data"],
  });
  return count;
}

/** Insert one task row (with nested steps, if any). Touches the new task. */
export async function createTaskRow<A extends Omit<Prisma.AgentTaskCreateArgs, "select">>(
  s: WriteScope,
  args: A,
): Promise<Prisma.AgentTaskGetPayload<A>> {
  const task = await s.tx.agentTask.create(args) as Prisma.AgentTaskGetPayload<A> & { id: string };
  s.touch(task.id);
  return task;
}
