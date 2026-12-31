// TASK-4685, TASK-4811: a card's coordinator, picked and written against the real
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
    title: "Card", agentBotId: "worker", status: "IN_PROGRESS", coordinator: { holders: ["lead"] },
  } as never)) as { id: string };
  assert.deepEqual(await read(task.id), { bot: "worker", coordinator: "lead", status: "IN_PROGRESS" });

  await patch(task.id, { status: "REVIEW" });
  await assert.rejects(patch(task.id, {}, { named: "worker" }), handler.TaskWriteConflictError);
  await patch(task.id, {}, { named: "backup" });
  assert.deepEqual(await read(task.id), { bot: "worker", coordinator: "backup", status: "REVIEW" });

  // Handing the work to the only coordinator leaves the card without one.
  await patch(task.id, { status: "IN_PROGRESS", agentBotId: "backup" }, { holders: ["backup"] });
  assert.deepEqual(await read(task.id), { bot: "backup", coordinator: null, status: "IN_PROGRESS" });

  const audits = (await db!.raw.query(`SELECT meta::text AS meta FROM "AgentActivity" WHERE "taskId"=$1 AND meta::text LIKE '%coordinatorBotId%'`, [task.id])).rows;
  assert.equal(audits.length, 2);
});

type Coordinated = { id: string; coordinatorBotId: string | null };
const create = (coordinator: CoordinatorRequest, fields: Record<string, unknown> = {}) =>
  handler.TaskUpdateHandler.run(actor as never, (ctx) => ctx.createTask({ title: "Card", agentBotId: "worker", coordinator, ...fields } as never)) as unknown as Promise<Coordinated>;
const pickedFor = async (coordinator: CoordinatorRequest, fields?: Record<string, unknown>) => (await create(coordinator, fields)).coordinatorBotId;

test("a card goes to the coordinator with the fewest open assigned cards, and equals take turns", { skip }, async () => {
  const holders = ["fair-a", "fair-b"];
  // Neither closed or parked cards nor ones no bot has been given count.
  for (const fields of [{ status: "COMPLETED" }, { status: "PLANNING" }, { status: "REFINED" }, { agentBotId: null }]) await create({ named: "fair-a" }, fields);
  const first = await create({ named: "fair-a" });
  const waiting = await create({ named: "fair-a" }, { status: "IN_PROGRESS" });
  assert.deepEqual([await pickedFor({ holders }), await pickedFor({ holders })], ["fair-b", "fair-b"]);
  // Two each: fair-a was given one least recently, then it alternates. Naming the
  // one a card already has doesn't give it another turn.
  await patch(first.id, {}, { named: "fair-a" });
  assert.deepEqual([await pickedFor({ holders }), await pickedFor({ holders })], ["fair-a", "fair-b"]);
  assert.equal(await pickedFor({ holders: ["fair-b", "fair-new", "fair-a"] }), "fair-new");

  // A named bot wins whatever its load; a set one survives a change of worker.
  assert.equal(await pickedFor({ named: "fair-b" }), "fair-b");
  await patch(first.id, { agentBotId: "other" }, { holders });
  assert.equal((await read(first.id)).coordinator, "fair-a");
  // One that can no longer coordinate is replaced.
  await patch(waiting.id, { status: "REVIEW" }, { holders: ["fair-b"] });
  assert.equal((await read(waiting.id)).coordinator, "fair-b");
});

test("the card's own load doesn't count when it is given again, and its updated time stays", { skip }, async () => {
  const holders = ["again-a", "again-b"];
  const task = await create({ named: "again-a" });
  const updated = async () => (await db!.raw.query(`SELECT "updatedAt"::text AS at FROM "AgentTask" WHERE id=$1`, [task.id])).rows[0].at;
  const before = await updated();
  await create({ named: "again-b" });
  await patch(task.id, {}, { named: null, holders });
  assert.equal((await read(task.id)).coordinator, "again-a");
  await patch(task.id, {}, { named: null, holders: ["again-b"] });
  assert.equal((await read(task.id)).coordinator, "again-b");
  assert.equal(await updated(), before);
});

test("cards assigned at the same moment are spread evenly, however they are assigned", { skip }, async () => {
  const holders = ["race-a", "race-b"];
  const waiting = await Promise.all(Array.from({ length: 6 }, () => create({}, { agentBotId: null })));
  await Promise.all([
    ...Array.from({ length: 4 }, () => create({ holders })),
    ...waiting.slice(0, 3).map((task) => patch(task.id, { agentBotId: "worker" }, { holders })),
    ...waiting.slice(3).map((task) => handler.TaskUpdateHandler.run(actor as never, (ctx) =>
      ctx.writeStatus({ ...handler.claims.dispatchClaim(task.id, "worker"), coordinator: { holders } }))),
  ]);
  const { rows } = await db!.raw.query(`SELECT "coordinatorBotId" AS bot, count(*)::int AS n FROM "AgentTask" WHERE "coordinatorBotId" LIKE 'race-%' GROUP BY 1 ORDER BY 1`);
  assert.deepEqual(rows, [{ bot: "race-a", n: 5 }, { bot: "race-b", n: 5 }]);
  const audits = (await db!.raw.query(`SELECT 1 FROM "AgentActivity" WHERE "taskId"=$1 AND meta::text LIKE '%coordinatorBotId%'`, [waiting[5].id])).rows;
  assert.equal(audits.length, 1);
});

test("with one coordinator it is always that one, with none the card has none", { skip }, async () => {
  assert.deepEqual([await pickedFor({ holders: ["solo"] }), await pickedFor({ holders: ["solo"] })], ["solo", "solo"]);
  assert.equal(await pickedFor({ holders: [] }), null);
  assert.equal(await pickedFor({ holders: ["worker"] }), null);
});

test("a write that expects an earlier state is refused, and changes nothing", { skip }, async () => {
  const task = await handler.TaskUpdateHandler.run(actor as never, (ctx) => ctx.createTask({
    title: "Card", agentBotId: "worker", status: "IN_PROGRESS", coordinator: { holders: ["lead"] },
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
