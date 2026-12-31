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
 * Give the tasks positions 0..n in the order given, writing and touching only
 * the ones that move. Raw SQL so a card shifted by another one's move does not
 * bump updatedAt and read as edited (TASK-3987).
 */
export async function writePositions(s: WriteScope, orderedIds: readonly string[]): Promise<void> {
  if (orderedIds.length === 0) return;
  const moved = await s.tx.$queryRaw<Array<{ id: string }>>`
    UPDATE "AgentTask" AS t SET "position" = u.ord::int - 1
    FROM unnest(${[...orderedIds]}::text[]) WITH ORDINALITY AS u(id, ord)
    WHERE t."id" = u.id AND t."position" <> u.ord::int - 1
    RETURNING t."id"`;
  s.touch(...moved.map((t) => t.id));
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

/**
 * TASK-4564: a renamed bot's cards follow its new ID. Raw, so "updated" stays:
 * nothing about the card changed. Returns the open ones, for the boards showing them.
 */
export async function renameCardBot(
  tx: Prisma.TransactionClient, from: string, to: string,
): Promise<{ count: number; open: string[] }> {
  const rows = await tx.$queryRaw<{ id: string; status: TaskStatus }[]>`
    UPDATE "AgentTask" SET "agentBotId" = ${to} WHERE "agentBotId" = ${from} RETURNING id, status`;
  return { count: rows.length, open: rows.filter((r) => r.status !== "COMPLETED" && r.status !== "CANCELLED").map((r) => r.id) };
}

/**
 * TASK-4811: set the card's coordinator, and when it was given the card (the
 * tie-break of the next pick). Raw, so "updated" stays: filling one in is not
 * an edit of the card.
 */
export async function writeCoordinator(s: WriteScope, taskId: string, slug: string | null): Promise<void> {
  await s.tx.$executeRaw`
    UPDATE "AgentTask" SET "coordinatorBotId" = ${slug}, "coordinatorSetAt" = ${slug === null ? null : new Date()} WHERE "id" = ${taskId}`;
  s.touch(taskId);
}

/**
 * TASK-4685: a deleted bot stops coordinating open cards; the chain check asks
 * for another. Raw, so "updated" stays. Returns the cards.
 */
export async function clearDeletedCoordinator(tx: Prisma.TransactionClient, slug: string, before: Date): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "AgentTask" SET "coordinatorBotId" = NULL
    WHERE "coordinatorBotId" = ${slug} AND "status" NOT IN ('COMPLETED', 'CANCELLED') AND "updatedAt" < ${before}
    RETURNING id`;
  return rows.map((row) => row.id);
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
