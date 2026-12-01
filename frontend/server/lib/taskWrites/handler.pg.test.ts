// TASK-1396 against real PostgreSQL: a writer's own receipt shares the task
// write's transaction. When the receipt insert fails, the AgentTask write and
// its audit roll back with it and no task_changed event is published; when it
// succeeds, both commit and the event carries the task's id. Covers the Google
// Keep import (KeepTaskImport). Faults are injected with BEFORE INSERT triggers.
// A project deletion also publishes a task that joined the project concurrently.
// Applies the real migrations to a fresh database (pgTestDatabase.ts: set
// TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise).
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";

let db: PgTestDatabase | undefined;
let raw: PgTestDatabase["raw"] | undefined;
let prisma: PrismaClient;
let keep: typeof import("../keepImport");
let handler: typeof import("./handler");
let seq = 0;

const published: string[][] = [];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1396");
  raw = db.raw;
  process.env.DATABASE_URL = db.url;
  mock.module("./publish", { namedExports: { publishTaskChanged: async (ids: ReadonlySet<string>) => { published.push([...ids]); } } });
  ({ prisma } = await import("../prisma"));
  keep = await import("../keepImport");
  handler = await import("./handler");
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  published.length = 0;
  await raw!.query(`DROP TRIGGER IF EXISTS fail_receipt ON "AgentActivity"`);
  await raw!.query(`DROP TRIGGER IF EXISTS fail_receipt ON "KeepTaskImport"`);
});

async function injectReceiptFailure(table: "AgentActivity" | "KeepTaskImport", when = "true") {
  await raw!.query(`CREATE OR REPLACE FUNCTION fail_receipt() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'injected receipt failure'; END $$`);
  await raw!.query(`CREATE TRIGGER fail_receipt BEFORE INSERT ON "${table}" FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION fail_receipt()`);
}

const note = (account: string, items: string[]) => ({ name: `notes/${account}`, title: "Fixture list", account, unchecked_items: items });

async function keepTasks(title: string) {
  const { rows } = await raw!.query<{ id: string }>(`SELECT "id" FROM "AgentTask" WHERE "title" = $1`, [title]);
  return rows.map((r) => r.id);
}

test("keepImport: a failed import receipt rolls back the created task and its audit, and publishes nothing", { skip }, async () => {
  const account = "keep-fail";
  await keep.selectKeepSource(note(account, []));
  await injectReceiptFailure("KeepTaskImport");
  await assert.rejects(keep.syncKeepSource(note(account, ["Keep item that fails"])), /injected receipt failure/);
  assert.deepEqual(await keepTasks("Keep item that fails"), []);
  const { rows } = await raw!.query(`SELECT 1 FROM "AgentActivity" WHERE "actorId" = 'google-keep'`);
  assert.equal(rows.length, 0, "the creation audit rolled back with the task");
  assert.deepEqual(published, []);
});

test("keepImport: with the receipt written, the task and its receipt commit and the task id is published", { skip }, async () => {
  const account = "keep-ok";
  await keep.selectKeepSource(note(account, []));
  const result = await keep.syncKeepSource(note(account, ["Keep item that lands"]));
  assert.equal(result.created, 1);
  const [id] = await keepTasks("Keep item that lands");
  assert.ok(id);
  const { rows } = await raw!.query<{ taskId: string }>(`SELECT "taskId" FROM "KeepTaskImport" WHERE "content" = 'Keep item that lands'`);
  assert.deepEqual(rows, [{ taskId: id }]);
  assert.deepEqual(published, [[id]]);
});

/** Resolve once some session in this database waits on a lock (or fail after 10s). */
async function untilLockWait() {
  for (let i = 0; i < 200; i += 1) {
    const { rows } = await raw!.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
    if (rows[0].n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("no session started waiting on a lock");
}

test("deleteProject: a task joining the project while it is being deleted is unassigned and published", { skip }, async () => {
  seq += 1;
  const projectId = `p1396-${seq}`;
  const taskId = `t1396-${seq}`;
  await raw!.query(`INSERT INTO "AgentProject" ("id","name","updatedAt") VALUES ($1,$1,now())`, [projectId]);
  // A concurrent create: its uncommitted row references the project (holding
  // the foreign key's share lock) when the deletion starts.
  const writer = new pg.Client({ connectionString: db!.url });
  await writer.connect();
  try {
    await writer.query("BEGIN");
    await writer.query(
      `INSERT INTO "AgentTask" ("id","shortId","title","status","projectId","updatedAt")
       VALUES ($1,$2,'Concurrent task','QUEUED',$3,now())`, [taskId, `TASK-${19600 + seq}`, projectId]);
    const deletion = handler.TaskUpdateHandler.run({ actorType: "user", actorId: "fixture-user" }, (ctx) => ctx.deleteProject(projectId));
    await untilLockWait();
    await writer.query("COMMIT");
    await deletion;
  } finally {
    await writer.query("ROLLBACK").catch(() => {});
    await writer.end();
  }
  const { rows } = await raw!.query<{ projectId: string | null }>(`SELECT "projectId" FROM "AgentTask" WHERE "id" = $1`, [taskId]);
  assert.deepEqual(rows, [{ projectId: null }], "the foreign key unassigned the concurrent task");
  assert.deepEqual(published, [[taskId]], "the deletion's event names every task it unassigned");
});

test("createTask: concurrent creates each get a distinct, consecutive TASK-N (TASK-2207)", { skip }, async () => {
  await raw!.query(`INSERT INTO "AgentTask" ("id","shortId","title","status","updatedAt") VALUES ('t2207-seed','TASK-52070','seed','QUEUED',now())`);
  const actor = { actorType: "user" as const, actorId: "fixture-user" };
  // Hold the first create open after it allocates, so the others contend with it.
  const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) =>
    handler.TaskUpdateHandler.run(actor, async (ctx) => {
      const task = await ctx.createTask({ title: `concurrent ${i}` });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return task.shortId;
    })));
  const rejected = results.filter((r) => r.status === "rejected");
  assert.deepEqual(rejected, [], "no concurrent create may fail on a duplicate TASK-N");
  const ids = results.map((r) => (r as PromiseFulfilledResult<string>).value).sort();
  assert.deepEqual(ids, ["TASK-52071", "TASK-52072", "TASK-52073", "TASK-52074", "TASK-52075", "TASK-52076"]);
});
