/**
 * Status writes from outside PATCH: dispatch claims, failures and reviews,
 * cron completion, planning claims and releases, soft delete and the seed.
 * Private to the task write
 * handler.
 */

import type { $Enums, Prisma } from "@prisma/client";
import { clearsFocus } from "@/lib/taskFocus";
import { isArchivable } from "@/lib/taskArchive";
import { archiveMeta } from "./archive";
import { finishedFocusMeta, lockFocus } from "./focus";
import { updateTaskRow, type TaskRowData } from "./rows";
import type { ScopedActivity, WriteScope } from "./scope";

export interface TaskStatusWrite {
  taskId: string;
  /** The write; its status decides what the invariants clear (rows.ts). */
  data: TaskRowData & { status: $Enums.TaskStatus };
  /** Write only while the locked task still matches (a claim, for example). */
  guard?: Prisma.AgentTaskWhereInput;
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
 * audit what the status invariants cleared (statusExitAudits), with the
 * write. Takes no focus lock: a concurrent focus writer either finishes first
 * or waits on this row. Returns whether the task was written.
 */
export async function writeStatus(s: WriteScope, write: TaskStatusWrite): Promise<boolean> {
  const { taskId, data, guard } = write;
  const [locked] = await s.tx.$queryRaw<StatusLockedRow[]>`
    SELECT "focusRank", "archivedAt", "projectId" FROM "AgentTask" WHERE "id" = ${taskId} FOR UPDATE`;
  if (!locked) return false;
  if (guard && !(await s.tx.agentTask.findFirst({ where: { ...guard, id: taskId }, select: { id: true } }))) return false;
  await updateTaskRow(s, taskId, data);
  await s.record(...statusExitAudits(taskId, locked, data.status));
  return true;
}

/**
 * Apply each write, all or none (the run's one transaction), returning the
 * ids written in the order given. It holds several row locks, so it takes the
 * focus lock first, as every focus writer does before locking the focused set
 * in rank order; a different lock order here would deadlock against them.
 */
export async function writeStatuses(s: WriteScope, writes: readonly TaskStatusWrite[]): Promise<string[]> {
  await lockFocus(s.tx);
  const written: string[] = [];
  for (const write of writes) {
    if (await writeStatus(s, write)) written.push(write.taskId);
  }
  return written;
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
    select: { status: true, projectId: true },
  });
  if (!from) return false;
  const moved = await writeStatus(s, {
    taskId,
    data: { status: "IN_PROGRESS" },
    guard: { status: from.status, agentBotId: s.actor.actorId },
  });
  if (moved) {
    await s.record({
      type: "task.status_changed", taskId, projectId: from.projectId,
      meta: { from: from.status, to: "IN_PROGRESS", reason: "work_started" },
    });
  }
  return moved;
}
