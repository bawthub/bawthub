/**
 * TASK-1380 focus writes, private to the task write handler. Every focus
 * change runs in the handler's transaction and:
 *  1. takes the focus advisory lock FIRST, before any row lock, so focus
 *     writers are serialized (including a task joining the set, which no row
 *     lock covers) and can never deadlock with each other;
 *  2. row-locks the focused set and re-checks it under the lock;
 *  3. rewrites the order as ranks 1..n, writing only rows whose rank changed;
 *  4. records task.focus_changed for every task whose place moved, naming the
 *     actor. The audit is written under the row locks the write already
 *     holds: it commits or rolls back with the write, and recording it after
 *     commit would take its foreign-key locks in an order that deadlocks
 *     against the next focus writer.
 * Rank writes are raw SQL so curating focus does not bump updatedAt; they set
 * only focusRank and focusedAt.
 *
 * Finished tasks (COMPLETED, FAILED, CANCELLED, DELETED) lose focus through
 * the status invariants every handler status write applies (rows.ts). A
 * writer finishing a task concurrently either commits first, and its row
 * drops out of the locked set, or waits on our row lock, and its own write
 * clears the rank after ours.
 */

import { Prisma } from "@prisma/client";
import { FOCUS_CLEARING_STATUSES, placeFocused, type FocusOp } from "@/lib/taskFocus";
import type { WriteScope } from "./scope";

/** A state-dependent focus write that no longer applies (HTTP 409). */
export class FocusConflictError extends Error {
  constructor(message: string, readonly focused: string[]) {
    super(message);
  }
}

/** A focus request that is malformed whatever the state (HTTP 400). */
export class FocusRequestError extends Error {}

/** One task's focus before and after a write (ranks; null = unfocused). */
export interface FocusChange {
  taskId: string;
  /** The task's project, as the write found it, for its audit row. */
  projectId: string | null;
  from: number | null;
  to: number | null;
}

interface FocusedRow {
  id: string;
  focusRank: number;
}

const NOT_CLEARING = Prisma.sql`"status"::text NOT IN (${Prisma.join([...FOCUS_CLEARING_STATUSES])})`;

/** Serialize focus writers. Must be the transaction's first lock. */
export async function lockFocus(tx: Prisma.TransactionClient): Promise<void> {
  // pg_advisory_xact_lock returns void, which $queryRaw cannot deserialize.
  await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT true AS locked FROM pg_advisory_xact_lock(1380, 1)`;
}

/**
 * The focused set in order, row-locked. Call only while holding lockFocus.
 * Focused means focusRank IS NOT NULL, here and in the list filter; the
 * status invariant keeps finished tasks out. A row a concurrent writer is
 * finishing is re-read after its commit and drops out.
 */
export async function lockedFocusOrder(tx: Prisma.TransactionClient): Promise<FocusedRow[]> {
  return tx.$queryRaw<FocusedRow[]>`
    SELECT "id", "focusRank" FROM "AgentTask"
    WHERE "focusRank" IS NOT NULL
    ORDER BY "focusRank", "focusedAt", "id"
    FOR UPDATE`;
}

/**
 * Persist `next` as ranks 1..n. Rows that join get focusedAt = now; rows that
 * leave lose rank and focusedAt. Returns what the audit records: every row
 * written whose position in the order also moved (it joined, left, or was
 * moved or shifted). A rank write that only closes a gap left by a finished
 * task, and a shift that lands on the rank the row already held, are not
 * changes anyone made. Touches every row it wrote. focusedAt is timestamp(3)
 * holding UTC, as Prisma writes it, so now() is converted explicitly: the
 * database's session time zone need not be UTC.
 */
async function writeFocusOrder(
  s: WriteScope,
  current: readonly FocusedRow[],
  next: readonly string[],
): Promise<FocusChange[]> {
  const { tx } = s;
  const before = new Map(current.map((r) => [r.id, r.focusRank]));
  const order = current.map((r) => r.id);
  const ranked = next.flatMap((taskId, i) => (before.get(taskId) === i + 1 ? [] : [{ taskId, rank: i + 1 }]));
  const kept = new Set(next);
  const removed = order.filter((id) => !kept.has(id));

  const written: Array<{ id: string; projectId: string | null }> = [];
  if (ranked.length > 0) {
    written.push(...await tx.$queryRaw<Array<{ id: string; projectId: string | null }>>`
      UPDATE "AgentTask" AS t
      SET "focusRank" = u.rank, "focusedAt" = COALESCE(t."focusedAt", now() AT TIME ZONE 'UTC')
      FROM unnest(${ranked.map((r) => r.taskId)}::text[], ${ranked.map((r) => r.rank)}::int[]) AS u(id, rank)
      WHERE t."id" = u.id AND ${NOT_CLEARING}
      RETURNING t."id", t."projectId"`);
  }
  if (removed.length > 0) {
    written.push(...await tx.$queryRaw<Array<{ id: string; projectId: string | null }>>`
      UPDATE "AgentTask" SET "focusRank" = NULL, "focusedAt" = NULL WHERE "id" = ANY(${removed}::text[])
      RETURNING "id", "projectId"`);
  }
  s.touch(...written.map((r) => r.id));

  const projectOf = new Map(written.map((r) => [r.id, r.projectId]));
  const moved = (taskId: string) => projectOf.has(taskId) && order.indexOf(taskId) !== next.indexOf(taskId);
  return [
    ...next.flatMap((taskId, i) =>
      moved(taskId) ? [{ taskId, projectId: projectOf.get(taskId)!, from: before.get(taskId) ?? null, to: i + 1 }] : []),
    ...removed.filter(moved).map((taskId) => ({ taskId, projectId: projectOf.get(taskId)!, from: before.get(taskId)!, to: null })),
  ];
}

/** Audit `changes` (rows the caller holds locked) for the scope's actor, in its transaction, in the order given. */
async function recordFocusChanges(
  s: WriteScope,
  changes: readonly FocusChange[],
  meta: (ch: FocusChange) => Record<string, unknown>,
): Promise<void> {
  await s.record(...changes.map((ch) => ({ type: "task.focus_changed", taskId: ch.taskId, projectId: ch.projectId, meta: meta(ch) })));
}

/**
 * Apply `op` to one task. The caller holds lockFocus and has checked, under
 * the target's row lock, that the task's resulting status does not clear
 * focus. Audits every task whose place in the order changed: the target first
 * (reason "focus", with the placement), then the tasks it pushed down or let
 * move up (reason "shifted", byTaskId = the target). A no-op audits nothing.
 */
export async function applyFocusOp(s: WriteScope, taskId: string, op: FocusOp): Promise<void> {
  const current = await lockedFocusOrder(s.tx);
  const order = current.map((r) => r.id);
  const next = placeFocused(order, taskId, op);
  if (!next) throw new FocusConflictError("focus.anchorId is not a focused task", order);
  const changes = await writeFocusOrder(s, current, next);
  const targetFirst = [...changes.filter((ch) => ch.taskId === taskId), ...changes.filter((ch) => ch.taskId !== taskId)];
  await recordFocusChanges(s, targetFirst, (ch) => ch.taskId === taskId
    ? { from: ch.from, to: ch.to, reason: "focus", ...(op.on && { ...(op.placement && { placement: op.placement }), ...(op.anchorId && { anchorId: op.anchorId }) }) }
    : { from: ch.from, to: ch.to, reason: "shifted", byTaskId: taskId });
}

/**
 * Replace the whole focused order. `orderedIds` must be exactly the current
 * focused set; anything else is a stale view and gets a 409 carrying the
 * current order. Audits the tasks whose place in the order changed.
 */
export async function reorderFocus(s: WriteScope, orderedIds: readonly string[]): Promise<void> {
  if (new Set(orderedIds).size !== orderedIds.length) {
    throw new FocusRequestError("orderedIds must not repeat a task");
  }
  await lockFocus(s.tx);
  const current = await lockedFocusOrder(s.tx);
  const order = current.map((r) => r.id);
  const known = new Set(order);
  if (orderedIds.length !== order.length || !orderedIds.every((id) => known.has(id))) {
    throw new FocusConflictError("orderedIds must be exactly the current focused tasks", order);
  }
  const changes = await writeFocusOrder(s, current, orderedIds);
  await recordFocusChanges(s, changes, (ch) => ({ from: ch.from, to: ch.to, reason: "reorder" }));
}

/** The task.focus_changed meta when a finishing status took a task out of the order: one shape for every writer. */
export function finishedFocusMeta(from: number, status: string) {
  return { from, to: null, reason: "finished" as const, status };
}
