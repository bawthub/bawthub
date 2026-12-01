/**
 * TASK-1380 archive writes, private to the task write handler. Archiving
 * clears a finished task off the board's Done lane (src/lib/taskArchive.ts).
 * Any actor may archive or unarchive, and every change is audited as
 * task.archive_changed naming the actor:
 *  - an explicit PATCH {archived} (patch.ts decides it under the row lock and
 *    writes it here);
 *  - TASK-1413: a person closing a task (status into COMPLETED, FAILED or
 *    CANCELLED) archives it in the same write, so it skips the Done lane.
 *    Bot, cron, system and unidentified closes stay unarchived: Done is where
 *    people review what bots closed. Decided here from the request actor, never a client flag;
 *  - a status write that clears it: the status invariants (rows.ts) clear
 *    archivedAt on any status that cannot be archived, and the status audit
 *    (status.ts) records what the row held.
 */

import { Prisma } from "@prisma/client";
import { isArchivable } from "@/lib/taskArchive";
import type { ActivityActorType } from "../agentActivity";
import type { BoardScope } from "@/lib/taskBoard";
import { archiveAllIds } from "../taskBoardView";
import { GRID_TASK_INCLUDE } from "../taskStore";
import { lockFocus } from "./focus";
import type { ScopedActivity, WriteScope } from "./scope";

/** How one write changed a task's archivedAt. */
export interface ArchiveChange {
  from: Date | null;
  to: Date | null;
  /**
   * archive/unarchive = an explicit PATCH; close = a person closed the task;
   * status = a status that cannot be archived cleared it.
   */
  reason: "archive" | "unarchive" | "close" | "status";
}

/** The task.archive_changed meta: one shape for every writer. */
export function archiveMeta(change: ArchiveChange, status: string) {
  return {
    from: change.from?.toISOString() ?? null,
    to: change.to?.toISOString() ?? null,
    reason: change.reason,
    status,
  };
}

/**
 * Store an explicit archive change on a task the caller has row-locked and
 * checked. Raw SQL so curating the board, like focus, does not bump
 * updatedAt: an archived card keeps its place in the board's time filter.
 * Sets archivedAt only. archivedAt is timestamp(3) holding UTC, as Prisma
 * writes it, so now() is converted explicitly.
 */
export async function writeArchivedAt(tx: Prisma.TransactionClient, taskId: string, archived: boolean): Promise<void> {
  await tx.$executeRaw`
    UPDATE "AgentTask"
    SET "archivedAt" = ${archived ? Prisma.sql`COALESCE("archivedAt", now() AT TIME ZONE 'UTC')` : Prisma.sql`NULL`}
    WHERE "id" = ${taskId}`;
}

/**
 * TASK-1413: does this write archive the task because a person closed it?
 * Only a status change into an archivable status, by a user, on a task not
 * already archived, and only when the write doesn't say `archived` itself
 * (an explicit true is audited as "archive", an explicit false wins).
 */
export function archivesOnClose(input: {
  actorType: ActivityActorType;
  /** Null for an unidentified caller (no bot header, no signed-in user): treated as a bot. */
  actorId: string | null;
  from: string;
  to: string | undefined;
  archivedAt: Date | null;
  archived: boolean | undefined;
}): boolean {
  return input.actorType === "user" && input.actorId !== null
    && input.to !== undefined && input.to !== input.from
    && isArchivable(input.to) && !isArchivable(input.from)
    && input.archivedAt === null
    && input.archived === undefined;
}

/** One task a bulk archive change moved (TASK-1679). */
export interface BulkArchiveChanged {
  id: string;
  shortId: string;
}

/** What a bulk archive change did: the tasks it moved and, for an archive, the archivedAt it stamped. */
export interface BulkArchiveResult {
  tasks: BulkArchiveChanged[];
  /** The one archivedAt every task this archive moved now holds; Undo names it. Null for an unarchive or no change. */
  archivedAt: Date | null;
}

/** Which rows a bulk change may move, decided on the rows as locked. */
export type BulkArchiveGuard =
  /** Archive all: only confirmed ids the board scope still puts in Done. */
  | { kind: "archive"; scope: BoardScope }
  /** Undo: only tasks still holding the archivedAt that archive stamped (a later re-archive is left alone). */
  | { kind: "unarchive"; archivedAt: Date };

/**
 * TASK-1679: the board's "Archive all" and its Undo, in the run's one
 * transaction. Takes the focus lock first (the run locks several task rows),
 * then each row in id order, and only then decides, on the locked rows:
 *  - archive: the caller's confirmed ids, kept only where the board scope
 *    still puts the task in Done (archiveAllIds over the reread rows), so a
 *    task that left the filters, was reopened or cancelled since the confirm
 *    is skipped, and nothing beyond the confirmed set is ever added;
 *  - unarchive: only tasks still archived at exactly the Undo's archivedAt.
 * Each changed task is audited as task.archive_changed with the same reasons
 * as a single PATCH, and updatedAt is left alone.
 */
export async function setArchivedMany(
  s: WriteScope,
  taskIds: readonly string[],
  guard: BulkArchiveGuard,
): Promise<BulkArchiveResult> {
  const ids = [...new Set(taskIds)].sort();
  const none: BulkArchiveResult = { tasks: [], archivedAt: null };
  if (ids.length === 0) return none;
  await lockFocus(s.tx);
  const locked = await s.tx.$queryRaw<Array<{ id: string; shortId: string; status: string; projectId: string | null; archivedAt: Date | null }>>`
    SELECT "id", "shortId", "status"::text AS "status", "projectId", "archivedAt" FROM "AgentTask"
    WHERE "id" IN (${Prisma.join(ids)})
    ORDER BY "id"
    FOR UPDATE`;
  let changing: typeof locked;
  if (guard.kind === "archive") {
    const rows = await s.tx.agentTask.findMany({
      where: { id: { in: locked.map((t) => t.id) }, status: { not: "DELETED" } },
      include: GRID_TASK_INCLUDE,
    });
    const inScope = new Set(archiveAllIds(rows, guard.scope));
    changing = locked.filter((t) => inScope.has(t.id) && isArchivable(t.status) && t.archivedAt === null);
  } else {
    const at = guard.archivedAt.getTime();
    changing = locked.filter((t) => t.archivedAt !== null && t.archivedAt.getTime() === at);
  }
  if (changing.length === 0) return none;
  const archived = guard.kind === "archive";
  const changedIds = changing.map((t) => t.id);
  const after = await s.tx.$queryRaw<Array<{ id: string; archivedAt: Date | null }>>`
    UPDATE "AgentTask"
    SET "archivedAt" = ${archived ? Prisma.sql`now() AT TIME ZONE 'UTC'` : Prisma.sql`NULL`}
    WHERE "id" IN (${Prisma.join(changedIds)})
    RETURNING "id", "archivedAt"`;
  const to = new Map(after.map((r) => [r.id, r.archivedAt]));
  const audits: ScopedActivity[] = changing.map((t) => ({
    type: "task.archive_changed",
    taskId: t.id,
    projectId: t.projectId,
    meta: archiveMeta({ from: t.archivedAt, to: to.get(t.id) ?? null, reason: archived ? "archive" : "unarchive" }, t.status),
  }));
  await s.record(...audits);
  return {
    tasks: changing.map((t) => ({ id: t.id, shortId: t.shortId })),
    archivedAt: archived ? (after[0]?.archivedAt ?? null) : null,
  };
}
