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

async function main(): Promise<number> {
  const result = await resetOwnerSetup({ db: prisma, presetCode: process.env.BAWTHUB_OWNER_SETUP_CODE });
  if (result.state === "done") console.log("Owner setup is complete.");
  return 0;
}

// Not top-level await: tsx compiles these scripts to CommonJS, which refuses it.
main()
  .catch((err) => {
    console.error(`setup:reset failed: ${(err as Error).message}`);
    return 1;
  })
  .then(async (code) => {
    await prisma.$disconnect();
    process.exit(code);
  });
