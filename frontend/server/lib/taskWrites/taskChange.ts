import type { Prisma } from "@prisma/client";
import { prisma } from "../prisma";
import { readGridRows, type GridTaskRow } from "../taskGridRows";

/**
 * TASK-3180: the BLOCKED total the Tasks nav badge shows, stamped with the
 * database clock (epoch ms). Reads are serialized under a transaction advisory
 * lock, so a later stamp always comes from a later snapshot. Both the
 * task_changed publish and the badge's own HTTP read use this, so every value
 * a client holds is ordered by its stamp and an older one never replaces a
 * newer one, whichever path delivered it.
 */
export const BLOCKED_COUNT_LOCK_KEY = 3180_0001;

/** More changed tasks than this and the event names them without their rows: the client reloads. */
export const TASK_CHANGED_MAX_ROWS = 50;

export interface StampedBlockedCount {
  count: number;
  at: number;
}

/** What a committed write changed, read after it: the stamped BLOCKED total and the changed tasks' grid rows. */
export interface TaskChange extends StampedBlockedCount {
  /** Rows of the changed tasks (a changed id without one is deleted); null for a set too large to send. */
  rows: GridTaskRow[] | null;
}

/** The database clock (epoch ms) every stamp here comes from. */
export async function readClock(): Promise<number> {
  const rows = await prisma.$queryRaw<{ at: number }[]>`
    SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS at`;
  return Number(rows[0].at);
}

async function stampedRead<T>(read: (tx: Prisma.TransactionClient) => Promise<T>): Promise<(StampedBlockedCount & { extra: T }) | null> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BLOCKED_COUNT_LOCK_KEY})`;
      const extra = await read(tx);
      const rows = await tx.$queryRaw<{ n: number; at: number }[]>`
        SELECT count(*)::int AS n, (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS at
        FROM "AgentTask" WHERE status = 'BLOCKED'`;
      return { count: Number(rows[0].n), at: Number(rows[0].at), extra };
    });
  } catch (err) {
    console.error("[taskWrites] task change read failed", { err });
    return null;
  }
}

/** The stamped total, or null when the read fails. */
export async function readBlockedCount(): Promise<StampedBlockedCount | null> {
  const read = await stampedRead(async () => null);
  return read && { count: read.count, at: read.at };
}

/**
 * TASK-3987: the total and the changed tasks' rows under one stamp, so open
 * boards write the rows into their cache instead of reloading every task.
 * Null when the read fails (task_changed then carries ids only).
 */
export async function readTaskChange(ids: ReadonlySet<string>): Promise<TaskChange | null> {
  const read = await stampedRead((tx) =>
    ids.size > TASK_CHANGED_MAX_ROWS ? Promise.resolve(null) : readGridRows(tx, { ids: [...ids] }));
  return read && { count: read.count, at: read.at, rows: read.extra };
}
