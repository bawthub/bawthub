/**
 * setup:reset (TASK-1467 §5) — operator recovery for a lost owner setup code.
 * Run from the server shell, where DATABASE_URL is set:
 *
 *   pnpm setup:reset
 *
 * pending → prints a new code; claimed → back to pending with a new code, or
 * finishes setup if the owner account already exists; done → refused.
 */

import { prisma } from "../lib/prisma";
import { resetOwnerSetup } from "../lib/auth/bootstrap";

try {
  const result = await resetOwnerSetup({ db: prisma, presetCode: process.env.BAWTHUB_OWNER_SETUP_CODE });
  if (result.state === "done") console.log("Owner setup is complete.");
} catch (err) {
  console.error(`setup:reset failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
