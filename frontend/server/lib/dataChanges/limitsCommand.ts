import type { Prisma } from "@prisma/client";
import { LIMITS_SLASH_RECORD } from "@/lib/slashCommandRecords";

/**
 * Adds `/limits` to an install whose commands were saved before it existed.
 * An empty table gets it with the other starting commands, and a `/limits` of
 * the user's own stays as it is.
 */
export async function addLimitsCommand(tx: Prisma.TransactionClient): Promise<void> {
  const last = await tx.slashCommand.aggregate({ _max: { sortOrder: true } });
  if (last._max.sortOrder === null) return;
  const { args: _none, ...command } = LIMITS_SLASH_RECORD;
  await tx.slashCommand.createMany({
    data: [{ ...command, sortOrder: last._max.sortOrder + 1 }],
    skipDuplicates: true,
  });
}
