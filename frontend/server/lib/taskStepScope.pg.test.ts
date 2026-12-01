// TASK-1129 against real PostgreSQL: single-step PATCH/DELETE
// /api/tasks/tasks/:id/steps/:stepId refuse a stepId of another task with a
// 404 before any write. Neither step row, task row nor activity log changes,
// and a step of the URL's own task still updates and is audited against it.
// Applies the real migrations to a fresh database (pgTestDatabase.ts: set
// TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise).
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AppEnv } from "./env";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let raw: PgTestDatabase["raw"] | undefined;
let prisma: PrismaClient;
let app: Hono<AppEnv>;
let seq = 0;
const published: string[][] = [];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1129");
  raw = db.raw;
  process.env.DATABASE_URL = db.url;
  const realBotInfo = await import("./botInfo");
  mock.module("./botInfo", { namedExports: { ...realBotInfo, getBotDefaultModel: async () => null } });
  // The post-commit publish must not reach a live llm-bawt.
  mock.module("./taskWrites/publish", {
    namedExports: { publishTaskChanged: async (ids: ReadonlySet<string>) => { published.push([...ids]); } },
  });
  ({ prisma } = await import("./prisma"));
  const { Hono } = await import("hono");
  const { registerTaskRecordRoutes } = await import("../routes/task-records");
  app = new Hono<AppEnv>();
  registerTaskRecordRoutes(app);
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

/** A QUEUED task with one PENDING step; returns both ids. */
async function taskWithStep() {
  seq += 1;
  const taskId = `t1129-${seq}`;
  await raw!.query(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","updatedAt") VALUES ($1,$2,$3,'QUEUED',now())`,
    [taskId, `TASK-${9100 + seq}`, `Fixture ${seq}`],
  );
  const stepId = `s1129-${seq}`;
  await raw!.query(
    `INSERT INTO "AgentStep" ("id","taskId","orderIndex","title","status","updatedAt") VALUES ($1,$2,0,$3,'PENDING',now())`,
    [stepId, taskId, `Step ${seq}`],
  );
  return { taskId, stepId };
}

async function snapshot(taskIds: string[], stepId: string) {
  const step = await raw!.query(`SELECT "taskId","title","status","updatedAt" FROM "AgentStep" WHERE "id" = $1`, [stepId]);
  const tasks = await raw!.query(`SELECT "id","status","updatedAt" FROM "AgentTask" WHERE "id" = ANY($1) ORDER BY "id"`, [taskIds]);
  const activity = await raw!.query(`SELECT "id" FROM "AgentActivity" WHERE "taskId" = ANY($1)`, [taskIds]);
  return { step: step.rows, tasks: tasks.rows, activity: activity.rows.length };
}

const stepUrl = (taskId: string, stepId: string) => `/api/tasks/tasks/${taskId}/steps/${stepId}`;
const patchStep = (taskId: string, stepId: string, body: unknown) => app.request(stepUrl(taskId, stepId), {
  method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

test("PATCH a step through another task's URL is a 404 and writes nothing", { skip }, async () => {
  const a = await taskWithStep();
  const b = await taskWithStep();
  const beforeState = await snapshot([a.taskId, b.taskId], b.stepId);
  published.length = 0;

  const res = await patchStep(a.taskId, b.stepId, { title: "hijacked", status: "COMPLETED" });

  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "Step not found" });
  assert.deepEqual(await snapshot([a.taskId, b.taskId], b.stepId), beforeState, "step, both tasks and activity unchanged");
  assert.deepEqual(published.flat(), [], "no task published as changed");
});

test("DELETE a step through another task's URL is a 404 and writes nothing", { skip }, async () => {
  const a = await taskWithStep();
  const b = await taskWithStep();
  const beforeState = await snapshot([a.taskId, b.taskId], b.stepId);
  published.length = 0;

  const res = await app.request(stepUrl(a.taskId, b.stepId), { method: "DELETE" });

  assert.equal(res.status, 404);
  assert.deepEqual(await snapshot([a.taskId, b.taskId], b.stepId), beforeState, "step still exists; tasks and activity unchanged");
  assert.deepEqual(published.flat(), [], "no task published as changed");
});

test("PATCH of an unknown step is a 404, not a 500", { skip }, async () => {
  const a = await taskWithStep();
  const res = await patchStep(a.taskId, "no-such-step", { title: "x" });
  assert.equal(res.status, 404);
});

test("a step of the URL's own task still updates, deletes, and is audited against that task", { skip }, async () => {
  const a = await taskWithStep();

  const patched = await patchStep(a.taskId, a.stepId, { status: "COMPLETED" });
  assert.equal(patched.status, 200);
  assert.equal(((await patched.json()) as { status: string }).status, "COMPLETED");
  const changed = await raw!.query(`SELECT "taskId" FROM "AgentActivity" WHERE "type" = 'step.status_changed' AND "meta"->>'stepId' = $1`, [a.stepId]);
  assert.deepEqual(changed.rows, [{ taskId: a.taskId }]);

  const deleted = await app.request(stepUrl(a.taskId, a.stepId), { method: "DELETE" });
  assert.equal(deleted.status, 200);
  const gone = await raw!.query(`SELECT 1 FROM "AgentStep" WHERE "id" = $1`, [a.stepId]);
  assert.equal(gone.rows.length, 0);
  const audit = await raw!.query(`SELECT "taskId" FROM "AgentActivity" WHERE "type" = 'step.deleted' AND "meta"->>'stepId' = $1`, [a.stepId]);
  assert.deepEqual(audit.rows, [{ taskId: a.taskId }]);
});
