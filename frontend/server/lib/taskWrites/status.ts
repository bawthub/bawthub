/**
 * Status writes from outside PATCH: dispatch claims, failures and reviews,
 * soft delete and the seed. Private to the task write handler.
 */

import type { $Enums, Prisma } from "@prisma/client";
import { clearsFocus } from "@/lib/taskFocus";
import { isArchivable } from "@/lib/taskArchive";
import { archiveMeta } from "./archive";
import { finishedFocusMeta } from "./focus";
import { rankCoordinators, resolveCoordinator, type CoordinatorRequest } from "../taskCoordinator";
import { taskFieldChanges } from "./changes";
import { updateTaskRow, writeCoordinator, type TaskRowData } from "./rows";
import type { ScopedActivity, WriteScope } from "./scope";
import { keepReplacedText, replacedText } from "./textRevisions";

export interface TaskStatusWrite {
  taskId: string;
  /** The write; its status decides what the invariants clear (rows.ts). */
  data: TaskRowData & { status: $Enums.TaskStatus };
  /** Write only while the locked task still matches (a claim, for example). */
  guard?: Prisma.AgentTaskWhereInput;
  /** Why the status moved, for its history entry. */
  reason?: string;
  /** For a write that gives the card to a bot: who can coordinate it (requestedCoordinator). */
  coordinator?: CoordinatorRequest;
}

/** What a status write's lock read: the columns the status invariants may clear. */
export interface StatusLockedRow {
  focusRank: number | null;
  archivedAt: Date | null;
  projectId: string | null;
}

/**
 * The audits for what writing `status` cleared on a row that held `locked`:
 * task.focus_changed when a finishing status cleared a focused task,
 * task.archive_changed when a status that cannot be archived cleared an
 * archived one. One rule for every status writer (here and patch.ts).
 */
export function statusExitAudits(taskId: string, locked: StatusLockedRow, status: string): ScopedActivity[] {
  const audits: ScopedActivity[] = [];
  if (locked.focusRank !== null && clearsFocus(status)) {
    audits.push({ type: "task.focus_changed", taskId, projectId: locked.projectId, meta: finishedFocusMeta(locked.focusRank, status) });
  }
  if (locked.archivedAt !== null && !isArchivable(status)) {
    audits.push({
      type: "task.archive_changed", taskId, projectId: locked.projectId,
      meta: archiveMeta({ from: locked.archivedAt, to: null, reason: "status" }, status),
    });
  }
  return audits;
}

/**
 * Row-lock the task, apply the write while it still matches `guard`, and
 * audit the status change and what its invariants cleared (statusExitAudits),
 * with the write. A response or description it replaces is kept
 * (textRevisions.ts). A delete is audited by its caller as task.deleted, not
 * as a status change. Takes no focus lock: a concurrent focus writer either finishes first
 * or waits on this row. Returns whether the task was written.
 */
export async function writeStatus(s: WriteScope, write: TaskStatusWrite): Promise<boolean> {
  const { taskId, data, guard, reason } = write;
  // The pick lock comes before the row lock.
  const ranked = write.coordinator && await rankCoordinators(s.tx, write.coordinator, taskId);
  const [locked] = await s.tx.$queryRaw<Array<StatusLockedRow & {
    status: string; agentBotId: string | null; coordinatorBotId: string | null; response: string | null; description: string | null;
  }>>`
    SELECT "status"::text AS "status", "agentBotId", "coordinatorBotId", "focusRank", "archivedAt", "projectId", "response", "description"
    FROM "AgentTask" WHERE "id" = ${taskId} FOR UPDATE`;
  if (!locked) return false;
  if (guard && !(await s.tx.agentTask.findFirst({ where: { ...guard, id: taskId }, select: { id: true } }))) return false;
  const botId = data.agentBotId === undefined ? locked.agentBotId : data.agentBotId as string | null;
  await updateTaskRow(s, taskId, data);
  const audits = statusExitAudits(taskId, locked, data.status);
  if (data.status !== locked.status && data.status !== "DELETED") {
    audits.unshift({
      type: "task.status_changed", taskId, projectId: locked.projectId,
      meta: { from: locked.status, to: data.status, ...(reason ? { reason } : {}) },
    });
  }
  const coordinator = ranked && resolveCoordinator(locked.coordinatorBotId, { agentBotId: botId, status: data.status }, undefined, ranked);
  if (coordinator?.ok && coordinator.coordinatorBotId !== undefined) {
    const { coordinatorBotId } = coordinator;
    await writeCoordinator(s, taskId, coordinatorBotId);
    audits.push({
      type: "task.updated", taskId, projectId: locked.projectId, meta: { changes: taskFieldChanges(locked, { coordinatorBotId }) },
    });
  }
  await s.record(...audits);
  await keepReplacedText(s.tx, taskId, s.actor, replacedText(locked, data));
  s.moved({
    taskId, before: { status: locked.status, botId: locked.agentBotId },
    after: { status: data.status, botId },
  });
  return true;
}

/** TASK-1754: statuses the assignee's own work moves to IN_PROGRESS. */
export const WORK_STARTS_FROM = ["QUEUED", "REFINED"] as const;

/**
 * TASK-1754: the assigned bot is working on its task (it edited the task or
 * its steps, or linked its turn), so a QUEUED/REFINED task moves to
 * IN_PROGRESS, audited as a status change. Only that bot, only from those
 * statuses: REVIEW, BUG, COMPLETED and the rest are never touched. Returns
 * whether the task moved.
 */
export async function startWork(s: WriteScope, taskId: string): Promise<boolean> {
  if (s.actor.actorType !== "bot") return false;
  const from = await s.tx.agentTask.findFirst({
    where: { id: taskId, agentBotId: s.actor.actorId, status: { in: [...WORK_STARTS_FROM] } },
    select: { status: true },
  });
  if (!from) return false;
  return writeStatus(s, {
    taskId,
    data: { status: "IN_PROGRESS" },
    guard: { status: from.status, agentBotId: s.actor.actorId },
    reason: "work_started",
  });
}
