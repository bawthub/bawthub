// TASK-4896: an install already in use keeps its slash commands as they were.
// Real migrations; set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: typeof import("../prisma")["prisma"];
let change: typeof import("./builtInSlashCommands");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4896");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
  change = await import("./builtInSlashCommands");
});
after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  await db?.close();
});
beforeEach(async () => {
  if (skip) return;
  await prisma.slashCommand.deleteMany();
  await prisma.removedSlashCommand.deleteMany();
  await prisma.dataChange.deleteMany();
});

const run = () => prisma.$transaction(async (tx) => { await change.moveBuiltInSlashCommands(tx); });
const removed = async () => (await prisma.removedSlashCommand.findMany()).map((row) => row.actionId).sort();
const saved = () => prisma.slashCommand.findMany({
  orderBy: { sortOrder: "asc" }, select: { trigger: true, template: true, actionId: true },
});

test("a new install gets every built-in", { skip }, async () => {
  await run();
  assert.deepEqual([await removed(), await saved()], [[], []]);
});

test("a used list stays as it is: its copies replace the built-ins and deleted ones stay gone", { skip }, async () => {
  await prisma.dataChange.create({ data: { name: "limits-slash-command" } });
  const rows = [
    { trigger: "tail", template: "self tail 40", actionId: null },
    { trigger: "usage", template: "", actionId: "limits" },
    { trigger: "private", template: "my note", actionId: null },
  ];
  await prisma.slashCommand.createMany({ data: rows.map((row, sortOrder) => ({ ...row, title: "Mine", sortOrder })) });
  await run();
  assert.deepEqual(await saved(), rows);
  // /private never came to this install, so it is still offered.
  assert.deepEqual(await removed(), ["forward", "limits", "new-chat", "recap", "tail"]);
});

test("the saved /new runs the action, whatever it was renamed to", { skip }, async () => {
  await prisma.slashCommand.createMany({ data: [
    { trigger: "fresh", title: "New", template: "/new", sortOrder: 0 },
    { trigger: "new2", title: "Mine", template: "/new 90m", sortOrder: 1 },
  ] });
  await run();
  assert.deepEqual(await saved(), [
    { trigger: "fresh", template: "", actionId: "new-chat" },
    { trigger: "new2", template: "/new 90m", actionId: null },
  ]);
});
