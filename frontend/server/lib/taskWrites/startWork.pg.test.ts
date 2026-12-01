// TASK-1754 against real PostgreSQL: the assigned bot's own work on its task
// moves QUEUED/REFINED to IN_PROGRESS with a status_changed audit. Another
// bot, a user, an explicit status write and REVIEW/BUG/COMPLETED tasks are
// left alone. Applies the real migrations to a fresh database
// (pgTestDatabase.ts: TENANT_PG_TEST_URL must be a THROWAWAY cluster).
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";

let db: PgTestDatabase | undefined;
let handler: typeof import("./handler");
let seq = 0;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1754");
  process.env.DATABASE_URL = db.url;
  mock.module("./publish", { namedExports: { publishTaskChanged: async () => {} } });
  handler = await import("./handler");
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("../prisma");
  await prisma.$disconnect();
  await db?.close();
});

async function task(status: string, agentBotId: string | null = "worker"): Promise<string> {
  seq += 1;
  const id = `t1754-${seq}`;
  await db!.raw.query(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","agentBotId","updatedAt")
     VALUES ($1,$2,'Fixture task',$3,$4,now())`, [id, `TASK-${17540 + seq}`, status, agentBotId]);
  return id;
}

async function statusOf(id: string): Promise<string> {
  const { rows } = await db!.raw.query<{ status: string }>(`SELECT "status"::text AS status FROM "AgentTask" WHERE id=$1`, [id]);
  return rows[0].status;
}

async function workStartedAudits(id: string): Promise<number> {
  const { rows } = await db!.raw.query<{ n: string }>(
    `SELECT count(*) AS n FROM "AgentActivity" WHERE "taskId"=$1 AND type='task.status_changed' AND meta->>'reason'='work_started'`, [id]);
  return Number(rows[0].n);
}

const worker = { actorType: "bot", actorId: "worker" } as const;

test("the assignee's step write moves QUEUED and REFINED to IN_PROGRESS, audited once", { skip }, async () => {
  for (const from of ["QUEUED", "REFINED"]) {
    const id = await task(from);
    await handler.TaskUpdateHandler.run(worker, (ctx) => ctx.createSteps(id, [{ title: "first" }]));
    assert.equal(await statusOf(id), "IN_PROGRESS", from);
    assert.equal(await workStartedAudits(id), 1, from);
    await handler.TaskUpdateHandler.run(worker, (ctx) => ctx.createSteps(id, [{ title: "second" }]));
    assert.equal(await workStartedAudits(id), 1, "already in progress: no second audit");
  }
});

test("a patch without a status moves it; a patch that sets one keeps its own", { skip }, async () => {
  const edited = await task("QUEUED");
  const result = await handler.TaskUpdateHandler.run(worker, (ctx) => ctx.patchTask({ taskId: edited, fields: { description: "notes" } }));
  assert.equal(await statusOf(edited), "IN_PROGRESS");
  assert.equal(result.task.status, "IN_PROGRESS", "the returned row shows the promotion");

  const paused = await task("REFINED");
  await handler.TaskUpdateHandler.run(worker, (ctx) => ctx.patchTask({ taskId: paused, fields: { status: "QUEUED" } }));
  assert.equal(await statusOf(paused), "QUEUED");
});

test("another bot, a user, or a finished/review task is never moved", { skip }, async () => {
  const other = await task("QUEUED");
  await handler.TaskUpdateHandler.run({ actorType: "bot", actorId: "reviewer" }, (ctx) => ctx.createSteps(other, [{ title: "x" }]));
  const byUser = await task("QUEUED");
  await handler.TaskUpdateHandler.run({ actorType: "user", actorId: "operator" }, (ctx) => ctx.createSteps(byUser, [{ title: "x" }]));
  assert.equal(await statusOf(other), "QUEUED");
  assert.equal(await statusOf(byUser), "QUEUED");
  for (const status of ["REVIEW", "BUG", "COMPLETED", "BLOCKED"]) {
    const id = await task(status);
    await handler.TaskUpdateHandler.run(worker, (ctx) => ctx.startWork(id));
    assert.equal(await statusOf(id), status);
  }
});
