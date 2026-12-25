// TASK-1368 BLOCKED invariant against real PostgreSQL: blockedReason is
// non-null exactly while status is BLOCKED, for every writer (all through the
// task write handler, TASK-1396) and under concurrent updates. Applies the
// real migrations to a fresh database (pgTestDatabase.ts: set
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
let handler: typeof import("./taskWrites/handler");
let app: Hono<AppEnv>;
let seq = 0;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1368");
  raw = db.raw;
  // Point the app's Prisma singleton at the throwaway database before any
  // module that imports it loads. Side-effecting neighbours are stubbed.
  process.env.DATABASE_URL = db.url;
  const realBotInfo = await import("./botInfo");
  mock.module("./botInfo", { namedExports: { ...realBotInfo, getBotDefaultModel: async () => null } });
  // The post-commit publish must not reach a live llm-bawt.
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {} } });
  ({ prisma } = await import("./prisma"));
  handler = await import("./taskWrites/handler");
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

async function task(status: string, blockedReason: string | null = null) {
  seq += 1;
  const { rows } = await raw!.query<{ id: string }>(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","blockedReason","updatedAt")
     VALUES ($1,$2,$3,$4::"TaskStatus",$5,now()) RETURNING "id"`,
    [`t1368-${seq}`, `TASK-${9000 + seq}`, `Fixture ${seq}`, status, blockedReason],
  );
  return rows[0].id;
}

async function row(id: string) {
  const { rows } = await raw!.query<{ status: string; blockedReason: string | null; updatedAt: Date }>(
    `SELECT "status"::text AS "status", "blockedReason", "updatedAt" FROM "AgentTask" WHERE "id" = $1`, [id]);
  return rows[0];
}

function patch(id: string, body: unknown) {
  return app.request(`/api/tasks/tasks/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("BLOCKED round-trips with its reason through the API; leaving clears it", { skip }, async () => {
  const id = await task("IN_PROGRESS");
  const blocked = await patch(id, { status: "BLOCKED", blockedReason: "  Approve the shared-DB migration  " });
  assert.equal(blocked.status, 200, await blocked.clone().text());
  assert.equal(((await blocked.json()) as { blockedReason: string }).blockedReason, "Approve the shared-DB migration");
  assert.deepEqual(await row(id).then(({ status, blockedReason }) => ({ status, blockedReason })), {
    status: "BLOCKED", blockedReason: "Approve the shared-DB migration",
  });

  assert.equal((await patch(id, { title: "Renamed while blocked" })).status, 200);
  assert.equal((await row(id)).blockedReason, "Approve the shared-DB migration");
  assert.equal((await patch(id, { blockedReason: "Approve, then ship" })).status, 200);
  assert.equal((await row(id)).blockedReason, "Approve, then ship");

  assert.equal((await patch(id, { status: "COMPLETED" })).status, 200);
  assert.deepEqual(await row(id).then(({ status, blockedReason }) => ({ status, blockedReason })), {
    status: "COMPLETED", blockedReason: null,
  });
});

test("rejected writes leave the row unchanged: missing reason and invalid status are 400", { skip }, async () => {
  const id = await task("IN_PROGRESS");
  const before = await row(id);
  for (const body of [
    { status: "BLOCKED" },
    { status: "BLOCKED", blockedReason: "   " },
    { blockedReason: "only with BLOCKED" },
    { status: "BOGUS" },
    { status: "QUEUED,BLOCKED" },
  ]) {
    assert.equal((await patch(id, body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await row(id), before);
});

test("every writer's exit from BLOCKED clears the reason (task write handler)", { skip }, async () => {
  const actor = { actorType: "system", actorId: "pg-test" } as const;
  const run = handler.TaskUpdateHandler.run;

  const viaStatus = await task("BLOCKED", "r1");
  await run(actor, (ctx) => ctx.writeStatus({ taskId: viaStatus, data: { status: "FAILED", response: "gave up" } }));
  assert.equal((await row(viaStatus)).blockedReason, null);

  const [a, b] = [await task("BLOCKED", "r3"), await task("BLOCKED", "r4")];
  await run(actor, async (ctx) => {
    for (const taskId of [a, b]) await ctx.writeStatus({ taskId, data: { status: "CANCELLED" } });
  });
  assert.deepEqual([(await row(a)).blockedReason, (await row(b)).blockedReason], [null, null]);

  const viaDelete = await task("BLOCKED", "r5");
  await run(actor, (ctx) => ctx.softDeleteTask(viaDelete));
  assert.equal((await row(viaDelete)).blockedReason, null);

  // A non-user entering REVIEW needs check links (TASK-1422).
  const viaPatch = await task("BLOCKED", "r6");
  await run(actor, (ctx) => ctx.patchTask({ taskId: viaPatch, fields: { status: "REVIEW", agentBotId: "pg-bot", checkLinks: [{ label: "Board", path: "/tasks", steps: ["Open the card"] }] } }));
  assert.equal((await row(viaPatch)).blockedReason, null);

  const stays = await task("BLOCKED", "r7");
  await run(actor, (ctx) => ctx.patchTask({ taskId: stays, fields: { title: "no status change" } }));
  await run(actor, (ctx) => ctx.writeStatus({ taskId: stays, data: { status: "BLOCKED" } }));
  assert.equal((await row(stays)).blockedReason, "r7");
});

test("a reason edit racing an exit from BLOCKED loses with a conflict, not a stray reason", { skip }, async () => {
  const id = await task("BLOCKED", "original");

  // Another writer holds the row and moves it out of BLOCKED.
  await raw!.query("BEGIN");
  await raw!.query(`SELECT 1 FROM "AgentTask" WHERE "id" = $1 FOR UPDATE`, [id]);
  await raw!.query(`UPDATE "AgentTask" SET "status" = 'IN_PROGRESS', "blockedReason" = NULL WHERE "id" = $1`, [id]);

  // The route validated this PATCH against the stale BLOCKED read; the write
  // must wait on the row lock and then re-decide against IN_PROGRESS.
  let settled = false;
  const racing = handler.TaskUpdateHandler.run({ actorType: "user", actorId: "pg-test" }, (ctx) =>
    ctx.patchTask({ taskId: id, fields: { blockedReason: "late edit" } })).finally(() => { settled = true; });
  racing.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(settled, false, "the patch waits on the row lock");
  await raw!.query("COMMIT");

  await assert.rejects(racing, (err: unknown) => err instanceof handler.TaskWriteConflictError && /changed to IN_PROGRESS/.test((err as Error).message));
  assert.deepEqual(await row(id).then(({ status, blockedReason }) => ({ status, blockedReason })), {
    status: "IN_PROGRESS", blockedReason: null,
  });
});

test("BLOCKED is open: the list filter and the default list both return it", { skip }, async () => {
  const id = await task("BLOCKED", "decide");
  const filtered = await app.request("/api/tasks/tasks?status=blocked&limit=200");
  assert.equal(filtered.status, 200);
  const body = (await filtered.json()) as { tasks: Array<{ id: string; blockedReason: string }>; total: number };
  assert.ok(body.tasks.some((t) => t.id === id && t.blockedReason === "decide"));
  assert.equal(body.total, body.tasks.length);
  const all = (await (await app.request("/api/tasks/tasks?limit=500")).json()) as { tasks: Array<{ id: string }> };
  assert.ok(all.tasks.some((t) => t.id === id));
});
