// TASK-4707: installs already in use get /limits. Real migrations; set
// TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: typeof import("../prisma")["prisma"];
let change: typeof import("./limitsCommand");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4707");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
  change = await import("./limitsCommand");
});
after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  await db?.close();
});
beforeEach(async () => { if (!skip) await prisma.slashCommand.deleteMany(); });

const run = () => prisma.$transaction(change.addLimitsCommand);
const saved = () => prisma.slashCommand.findMany({
  orderBy: { sortOrder: "asc" }, select: { trigger: true, template: true, actionId: true, sortOrder: true },
});

test("saved commands gain /limits at the end; an empty table is left for the starting commands", { skip }, async () => {
  await run();
  assert.deepEqual(await saved(), []);
  await prisma.slashCommand.create({ data: { trigger: "tail", title: "Tail", template: "self tail", sortOrder: 6 } });
  await run();
  assert.deepEqual(await saved(), [
    { trigger: "tail", template: "self tail", actionId: null, sortOrder: 6 },
    { trigger: "limits", template: "", actionId: "limits", sortOrder: 7 },
  ]);
});

test("the user's own /limits stays theirs", { skip }, async () => {
  await prisma.slashCommand.create({ data: { trigger: "limits", title: "Mine", template: "my limits", sortOrder: 0 } });
  await run();
  assert.deepEqual(await saved(), [{ trigger: "limits", template: "my limits", actionId: null, sortOrder: 0 }]);
});
