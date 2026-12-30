// TASK-4685: a card's coordinator, written under the row lock against the real
// migrations. Uses pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY
// cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { CoordinatorRequest } from "./taskCoordinator";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let handler: typeof import("./taskWrites/handler");
const actor = { actorType: "bot", actorId: "lead" } as const;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4685");
  process.env.DATABASE_URL = db.url;
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {}, publishProjectChanged: async () => {} } });
  handler = await import("./taskWrites/handler");
});

after(async () => {
  if (skip) return;
  await (await import("./prisma")).prisma.$disconnect();
  await db?.close();
});

const patch = (id: string, fields: Record<string, unknown>, coordinator: CoordinatorRequest = {}) =>
  handler.TaskUpdateHandler.run(actor as never, (ctx) => ctx.patchTask({ taskId: id, fields, coordinator } as never));
const read = async (id: string) => (await db!.raw.query(`SELECT "agentBotId" AS bot, "coordinatorBotId" AS coordinator, status::text FROM "AgentTask" WHERE id=$1`, [id])).rows[0];

test("the coordinator is stored, kept through REVIEW, audited, and never the worker", { skip }, async () => {
  const task = await handler.TaskUpdateHandler.run(actor as never, (ctx) => ctx.createTask({
    title: "Card", agentBotId: "worker", status: "IN_PROGRESS", coordinator: { assigner: "lead" },
  } as never)) as { id: string };
  assert.deepEqual(await read(task.id), { bot: "worker", coordinator: "lead", status: "IN_PROGRESS" });

  await patch(task.id, { status: "REVIEW" });
  await assert.rejects(patch(task.id, {}, { named: null }), handler.TaskWriteConflictError);
  await assert.rejects(patch(task.id, {}, { named: "worker" }), handler.TaskWriteConflictError);
  await patch(task.id, {}, { named: "backup" });
  assert.deepEqual(await read(task.id), { bot: "worker", coordinator: "backup", status: "REVIEW" });

  // Handing the work to its coordinator leaves the card without one.
  await patch(task.id, { status: "IN_PROGRESS", agentBotId: "backup" });
  assert.deepEqual(await read(task.id), { bot: "backup", coordinator: null, status: "IN_PROGRESS" });

  const audits = (await db!.raw.query(`SELECT meta::text AS meta FROM "AgentActivity" WHERE "taskId"=$1 AND meta::text LIKE '%coordinatorBotId%'`, [task.id])).rows;
  assert.equal(audits.length, 2);
});

test("a write that expects an earlier state is refused, and changes nothing", { skip }, async () => {
  const task = await handler.TaskUpdateHandler.run(actor as never, (ctx) => ctx.createTask({
    title: "Card", agentBotId: "worker", status: "IN_PROGRESS", coordinator: { assigner: "lead" },
  } as never)) as { id: string };
  const expecting = (expected: unknown) => handler.TaskUpdateHandler.run(actor as never, (ctx) => ctx.patchTask({
    taskId: task.id, fields: { title: "Changed" }, expected } as never));
  for (const stale of [{ status: "REVIEW" }, { coordinatorBotId: null }, { status: "IN_PROGRESS", coordinatorBotId: "backup" }]) {
    await assert.rejects(expecting(stale), handler.TaskWriteConflictError);
  }
  assert.equal((await db!.raw.query(`SELECT title FROM "AgentTask" WHERE id=$1`, [task.id])).rows[0].title, "Card");
  await expecting({ status: "IN_PROGRESS", coordinatorBotId: "lead" });
  assert.equal((await db!.raw.query(`SELECT title FROM "AgentTask" WHERE id=$1`, [task.id])).rows[0].title, "Changed");
});

test("landing moves every REVIEW card to NEEDS_USER, with history, leaving its updated time", { skip }, async () => {
  const { readFileSync } = await import("node:fs");
  await db!.raw.query(`INSERT INTO "AgentTask" (id, "shortId", title, "agentBotId", status, "updatedAt") VALUES
    ('m-rev', 'TASK-m1', 'card', 'worker', 'REVIEW', '2026-01-02'), ('m-run', 'TASK-m2', 'card', 'worker', 'IN_PROGRESS', '2026-01-02')`);
  await db!.raw.query(readFileSync(new URL("../../prisma/migrations/20261228_task_review_to_needs_user/migration.sql", import.meta.url), "utf8"));
  const rows = (await db!.raw.query(`SELECT id, status::text, "updatedAt"::date::text AS day FROM "AgentTask" WHERE id LIKE 'm-%' ORDER BY id`)).rows;
  assert.deepEqual(rows, [{ id: "m-rev", status: "NEEDS_USER", day: "2026-01-02" }, { id: "m-run", status: "IN_PROGRESS", day: "2026-01-02" }]);
  const { rows: [{ meta }] } = await db!.raw.query(`SELECT meta FROM "AgentActivity" WHERE "taskId"='m-rev' AND type='task.status_changed'`);
  assert.deepEqual([meta.from, meta.to], ["REVIEW", "NEEDS_USER"]);
});
