import { prisma } from "../prisma";

/**
 * TASK-3180: the BLOCKED total the Tasks nav badge shows, stamped with the
 * database clock (epoch ms). Reads are serialized under a transaction advisory
 * lock, so a later stamp always comes from a later snapshot. Both the
 * task_changed publish and the badge's own HTTP read use this, so every value
 * a client holds is ordered by its stamp and an older one never replaces a
 * newer one, whichever path delivered it.
 */
export const BLOCKED_COUNT_LOCK_KEY = 3180_0001;

export interface StampedBlockedCount {
  count: number;
  at: number;
}

/** The stamped total, or null when the read fails (task_changed then omits it). */
export async function readBlockedCount(): Promise<StampedBlockedCount | null> {
  try {
    const rows = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BLOCKED_COUNT_LOCK_KEY})`;
      return tx.$queryRaw<{ n: number; at: number }[]>`
        SELECT count(*)::int AS n, (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS at
        FROM "AgentTask" WHERE status = 'BLOCKED'`;
    });
    const row = rows[0];
    return row ? { count: Number(row.n), at: Number(row.at) } : null;
  } catch (err) {
    console.error("[taskWrites] blocked count read failed", { err });
    return null;
  }
}
