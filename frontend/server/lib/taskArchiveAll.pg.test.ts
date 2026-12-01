// TASK-1679 Archive all against real PostgreSQL: POST archive-all archives
// the confirmed ids the board's Done lane still holds under its filters (any
// age, never open work, never cancelled), decided on the locked rows, never
// beyond the confirmed set, in one audited transaction without bumping
// updatedAt; POST unarchive (the Undo) restores only tasks still holding the
// archivedAt that archive stamped. Applies
// the real migrations to a fresh database (pgTestDatabase.ts: set
// TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise).
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import type { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AppEnv } from "./env";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let raw: PgTestDatabase["raw"] | undefined;
let prisma: PrismaClient;
let app: Hono<AppEnv>;
let seq = 0;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1679", { timezone: "America/New_York" });
  raw = db.raw;
  process.env.DATABASE_URL = db.url;
  // The post-commit publish must not reach a live llm-bawt.
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {}, publishProjectChanged: async () => {} } });
  ({ prisma } = await import("./prisma"));
  const { Hono } = await import("hono");
  const { registerTaskArchiveRoutes } = await import("../routes/task-archive");
  const { createServiceAuth } = await import("../middleware/serviceAuth");
  app = new Hono<AppEnv>();
  app.use("*", createServiceAuth({ sessions: false }));
  registerTaskArchiveRoutes(app);
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  await raw!.query(`DELETE FROM "AgentActivity"`);
  await raw!.query(`DELETE FROM "AgentTask"`);
});

const DAY_MS = 24 * 3600 * 1000;

/** A task in `status`, updated `ageDays` ago, optionally archived, for `bot`. */
async function task(status: string, opts: { ageDays?: number; archived?: boolean; bot?: string; title?: string } = {}) {
  seq += 1;
  const updated = new Date(Date.now() - (opts.ageDays ?? 0) * DAY_MS);
  const { rows } = await raw!.query<{ id: string }>(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","agentBotId","updatedAt","archivedAt")
     VALUES ($1,$2,$3,$4::"TaskStatus",$5,$6,$7) RETURNING "id"`,
    [`t1679-${seq}`, `TASK-${7000 + seq}`, opts.title ?? `Fixture ${seq}`, status, opts.bot ?? null,
      updated, opts.archived ? new Date("2026-01-01T00:00:00Z") : null],
  );
  return rows[0].id;
}

async function state(id: string) {
  const { rows } = await raw!.query<{ archivedAt: Date | null; updatedAt: Date }>(
    `SELECT "archivedAt", "updatedAt" FROM "AgentTask" WHERE "id" = $1`, [id]);
  return rows[0];
}

/** The ids the page would count: every row in the table (tests seed only what they mean). */
async function allIds() {
  return (await raw!.query<{ id: string }>(`SELECT "id" FROM "AgentTask"`)).rows.map((r) => r.id);
}

type Reply = { tasks: Array<{ id: string; shortId: string }>; count: number; archivedAt: string | null };

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(`/api/tasks/tasks${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("archive-all archives the Done lane at any age, and nothing open, cancelled or already archived", { skip }, async () => {
  const recent = await task("COMPLETED");
  const old = await task("FAILED", { ageDays: 90 });
  const cancelled = await task("CANCELLED");
  const open = await Promise.all(["QUEUED", "IN_PROGRESS", "REVIEW", "BLOCKED", "BUG"].map((s) => task(s)));
  const earlier = await task("COMPLETED", { archived: true });
  const before = await state(old);

  const res = await post("/archive-all", { ids: await allIds(), view: "kanban", updated: "1h" });
  assert.equal(res.status, 200);
  const body = await res.json() as Reply;
  assert.deepEqual(body.tasks.map((t) => t.id).sort(), [recent, old].sort());
  assert.equal(body.count, 2);
  // One stamp for the whole batch: the Undo names it. (The raw client reads
  // timestamp(3) in the test's local zone, so compare rows to each other.)
  assert.notEqual(body.archivedAt, null);
  assert.equal((await state(recent)).archivedAt?.getTime(), (await state(old)).archivedAt?.getTime());

  assert.notEqual((await state(recent)).archivedAt, null);
  assert.notEqual((await state(old)).archivedAt, null);
  // Curating the board keeps each card's place in the time filter.
  assert.equal((await state(old)).updatedAt.getTime(), before.updatedAt.getTime());
  assert.equal((await state(cancelled)).archivedAt, null);
  for (const id of open) assert.equal((await state(id)).archivedAt, null);
  // An earlier archive keeps its own time.
  assert.equal((await state(earlier)).archivedAt?.toISOString(), "2026-01-01T00:00:00.000Z");

  const audits = await raw!.query<{ taskId: string; meta: { reason: string } }>(
    `SELECT "taskId", "meta" FROM "AgentActivity" WHERE "type" = 'task.archive_changed' ORDER BY "taskId"`);
  assert.deepEqual(audits.rows.map((r) => [r.taskId, r.meta.reason]), [recent, old].sort().map((id) => [id, "archive"]));
});

test("archive-all follows the board's filters and search", { skip }, async () => {
  const mine = await task("COMPLETED", { bot: "vex", title: "Archive me" });
  const otherBot = await task("COMPLETED", { bot: "nova", title: "Archive me" });
  const otherTitle = await task("COMPLETED", { bot: "vex", title: "Keep me" });

  const res = await post("/archive-all", { ids: await allIds(), view: "kanban", bot: "vex", q: "archive" });
  assert.equal(res.status, 200);
  const body = await res.json() as { tasks: Array<{ id: string }> };
  assert.deepEqual(body.tasks.map((t) => t.id), [mine]);
  assert.equal((await state(otherBot)).archivedAt, null);
  assert.equal((await state(otherTitle)).archivedAt, null);
});

test("archive-all never goes beyond the confirmed ids", { skip }, async () => {
  const confirmed = await task("COMPLETED");
  const confirmedIds = await allIds();
  // Finished after the person counted: in Done now, but not confirmed.
  const later = await task("COMPLETED");
  const body = await (await post("/archive-all", { ids: confirmedIds, view: "kanban" })).json() as Reply;
  assert.deepEqual(body.tasks.map((t) => t.id), [confirmed]);
  assert.equal((await state(later)).archivedAt, null);
});

test("archive-all rechecks the scope on the locked rows: a confirmed task that left it is skipped", { skip }, async () => {
  const stays = await task("COMPLETED", { bot: "vex" });
  const cancelled = await task("COMPLETED", { bot: "vex" });
  const reassigned = await task("COMPLETED", { bot: "vex" });
  const reopened = await task("COMPLETED", { bot: "vex" });
  const ids = await allIds();
  // Between the confirm and the write:
  await raw!.query(`UPDATE "AgentTask" SET "status" = 'CANCELLED' WHERE "id" = $1`, [cancelled]);
  await raw!.query(`UPDATE "AgentTask" SET "agentBotId" = 'nova' WHERE "id" = $1`, [reassigned]);
  await raw!.query(`UPDATE "AgentTask" SET "status" = 'IN_PROGRESS' WHERE "id" = $1`, [reopened]);
  const body = await (await post("/archive-all", { ids: [...ids, "no-such-task"], view: "kanban", bot: "vex" })).json() as Reply;
  assert.deepEqual(body.tasks.map((t) => t.id), [stays]);
  for (const id of [cancelled, reassigned, reopened]) assert.equal((await state(id)).archivedAt, null);
});

test("archive-all decides under the row lock: a task cancelled while the write waits is skipped", { skip }, async () => {
  const stays = await task("COMPLETED");
  const racing = await task("COMPLETED");
  const ids = await allIds();
  // Hold racing's row so the request reads and then waits on it.
  await raw!.query("BEGIN");
  await raw!.query(`SELECT 1 FROM "AgentTask" WHERE "id" = $1 FOR UPDATE`, [racing]);
  const pending = post("/archive-all", { ids, view: "kanban" });
  for (let i = 0; i < 200; i += 1) {
    const { rowCount } = await raw!.query(
      `SELECT 1 FROM pg_stat_activity WHERE "wait_event_type" = 'Lock' AND "datname" = current_database()`);
    if (rowCount) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  await raw!.query(`UPDATE "AgentTask" SET "status" = 'CANCELLED' WHERE "id" = $1`, [racing]);
  await raw!.query("COMMIT");
  const body = await (await pending).json() as Reply;
  assert.deepEqual(body.tasks.map((t) => t.id), [stays]);
  assert.equal((await state(racing)).archivedAt, null);
});

test("unarchive restores the batch, only while each task still holds its archivedAt", { skip }, async () => {
  const a = await task("COMPLETED");
  const b = await task("FAILED");
  const earlier = await task("COMPLETED", { archived: true });
  const archived = await (await post("/archive-all", { ids: await allIds(), view: "kanban" })).json() as Reply;
  assert.deepEqual(archived.tasks.map((t) => t.id).sort(), [a, b].sort());
  // b was unarchived and archived again independently since.
  const rearchived = new Date("2026-02-02T00:00:00Z");
  await raw!.query(`UPDATE "AgentTask" SET "archivedAt" = $2 WHERE "id" = $1`, [b, rearchived]);

  const res = await post("/unarchive", { ids: [a, b, earlier], archivedAt: archived.archivedAt });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json() as Reply).tasks.map((t) => t.id), [a]);
  assert.equal((await state(a)).archivedAt, null);
  assert.equal((await state(b)).archivedAt?.getTime(), rearchived.getTime());
  assert.notEqual((await state(earlier)).archivedAt, null);
});

test("archive-all refuses the status view and malformed bodies; unarchive refuses bad ids", { skip }, async () => {
  await task("COMPLETED");
  const ids = await allIds();
  assert.equal((await post("/archive-all", { ids, view: "status" })).status, 400);
  assert.equal((await post("/archive-all", [])).status, 400);
  assert.equal((await post("/archive-all", { ids, bot: 3 })).status, 400);
  assert.equal((await post("/archive-all", { view: "kanban" })).status, 400);
  assert.equal((await post("/unarchive", { ids: "x", archivedAt: new Date().toISOString() })).status, 400);
  assert.equal((await post("/unarchive", { ids: [1], archivedAt: new Date().toISOString() })).status, 400);
  assert.equal((await post("/unarchive", { ids })).status, 400);
  assert.equal((await raw!.query(`SELECT 1 FROM "AgentTask" WHERE "archivedAt" IS NOT NULL`)).rowCount, 0);
});
