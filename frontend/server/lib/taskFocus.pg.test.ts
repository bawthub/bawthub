// TASK-1380 focus order against real PostgreSQL: ranks stay a dense, ordered,
// lock-serialized list; finished tasks always leave it, whichever writer
// finishes them through the task write handler (TASK-1396); and races
// resolve to a 409 or a correct order, never a stray rank. Archive (TASK-1380 too): only finished tasks archive, any status
// that cannot be archived clears it, every change is audited for its actor,
// and the list filters on it. Applies the real migrations to a fresh database
// (pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped
// otherwise).
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import type { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AppEnv } from "./env";
import { setRequestUser } from "./identity/requestUser";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let raw: PgTestDatabase["raw"] | undefined;
let prisma: PrismaClient;
let store: typeof import("./taskStore");
let handler: typeof import("./taskWrites/handler");
let actors: typeof import("./agentActivity");
let app: Hono<AppEnv>;
let seq = 0;

before(async () => {
  if (skip) return;
  // Like the shared production database, sessions do not default to UTC:
  // focusedAt must still hold UTC (Prisma's timestamp(3) convention).
  db = await createPgTestDatabase("t1380", { timezone: "America/New_York" });
  raw = db.raw;
  process.env.DATABASE_URL = db.url;
  const realBotInfo = await import("./botInfo");
  mock.module("./botInfo", { namedExports: { ...realBotInfo, getBotDefaultModel: async () => null } });
  // The post-commit publish must not reach a live llm-bawt.
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {} } });
  ({ prisma } = await import("./prisma"));
  store = await import("./taskStore");
  handler = await import("./taskWrites/handler");
  actors = await import("./agentActivity");
  const { Hono } = await import("hono");
  const { registerTaskRecordRoutes } = await import("../routes/task-records");
  const { registerTaskFocusRoutes } = await import("../routes/task-focus");
  app = new Hono<AppEnv>();
  const { createServiceAuth } = await import("../middleware/serviceAuth");
  // Sessions off: today's unverified bot-header attribution.
  app.use("*", createServiceAuth({ sessions: false }));
  // Stands in for the auth middleware: a signed-in user's entity id.
  app.use("*", async (c, next) => {
    const entity = c.req.header("x-test-entity");
    // Stands in for userGuard on the LAN dev host: a validated picked user, no identity proxy.
    const picked = c.req.header("x-test-picked-user");
    if (entity) setRequestUser(c, { id: entity, email: null, via: "proxy" });
    else if (picked) setRequestUser(c, { id: picked, email: null, via: "picker" });
    await next();
  });
  registerTaskRecordRoutes(app);
  registerTaskFocusRoutes(app);
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

// Each test starts from an empty focus order.
beforeEach(async () => {
  if (skip) return;
  await raw!.query(`UPDATE "AgentTask" SET "focusRank" = NULL, "focusedAt" = NULL`);
});

async function task(status = "QUEUED") {
  seq += 1;
  const { rows } = await raw!.query<{ id: string }>(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","updatedAt")
     VALUES ($1,$2,$3,$4::"TaskStatus",now() AT TIME ZONE 'UTC') RETURNING "id"`,
    [`t1380-${seq}`, `TASK-${9000 + seq}`, `Fixture ${seq}`, status],
  );
  return rows[0].id;
}

async function row(id: string) {
  const { rows } = await raw!.query<{ status: string; focusRank: number | null; focusedAt: Date | null; updatedAt: Date }>(
    `SELECT "status"::text AS "status", "focusRank", "focusedAt", "updatedAt" FROM "AgentTask" WHERE "id" = $1`, [id]);
  return rows[0];
}

/** The focused order as stored, highest focus first. */
async function order() {
  const { rows } = await raw!.query<{ id: string }>(
    `SELECT "id" FROM "AgentTask" WHERE "focusRank" IS NOT NULL ORDER BY "focusRank", "focusedAt", "id"`);
  return rows.map((r) => r.id);
}

async function ranks(ids: string[]) {
  return Promise.all(ids.map(async (id) => (await row(id)).focusRank));
}

function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return app.request(`/api/tasks/tasks${path}`, {
    method,
    headers: { ...(body !== undefined && { "content-type": "application/json" }), ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

const patch = (id: string, body: unknown) => request("PATCH", `/${id}`, body);
const shortIdOf = async (id: string) =>
  (await raw!.query<{ shortId: string }>(`SELECT "shortId" FROM "AgentTask" WHERE "id" = $1`, [id])).rows[0].shortId;

const PG_USER = { actorType: "user", actorId: "pg-test" } as const;
type Actor = Parameters<typeof handler.TaskUpdateHandler.run>[0];
/** One status write in its own run, for `actor`. */
const writeStatusAs = (actor: Actor, write: import("./taskWrites/handler").TaskStatusWrite) =>
  handler.TaskUpdateHandler.run(actor, (ctx) => ctx.writeStatus(write));
/** Status invariants under each writer's actor. Dispatch's claim fencing is tested in dispatchClaims.pg.test.ts. */
const as = {
  systemFinish: (id: string, status: "REVIEW" | "FAILED", response: string) =>
    writeStatusAs(actors.DISPATCH_ACTOR, { taskId: id, data: { status, response } }),
  cronCompletion: (id: string, response: string) => writeStatusAs(actors.CRON_PM_ACTOR, handler.claims.cronCompletion(id, response)),
  dispatchRelease: (id: string) => writeStatusAs(actors.CRON_PM_ACTOR, handler.claims.dispatchRelease(id)),
  dispatchClaim: (id: string, botId: string, actor: Actor) => writeStatusAs(actor, handler.claims.dispatchClaim(id, botId)),
  softDelete: (id: string, actor: Actor = PG_USER) => handler.TaskUpdateHandler.run(actor, (ctx) => ctx.softDeleteTask(id)),
  planningClaim: (ids: string[], projectId: string, planner: string) => handler.TaskUpdateHandler.run(actors.CRON_PM_ACTOR, (ctx) =>
    ctx.writeStatuses(ids.map((id) => handler.claims.planningClaim(id, projectId, planner)))),
  planningRelease: (ids: string[], planner: string) => handler.TaskUpdateHandler.run(actors.CRON_PM_ACTOR, (ctx) =>
    ctx.writeStatuses(ids.map((id) => handler.claims.planningRelease(id, planner)))),
};
/** A status write with no other intent, as a fixture step. */
const setStatus = (id: string, status: string) =>
  writeStatusAs(PG_USER, { taskId: id, data: { status: status as "QUEUED" } });

async function focusAll(ids: string[]) {
  for (const id of ids) assert.equal((await patch(id, { focus: { on: true } })).status, 200);
}

async function focusActivities(id: string) {
  const { rows } = await raw!.query<{ meta: Record<string, unknown> }>(
    `SELECT "meta" FROM "AgentActivity" WHERE "taskId" = $1 AND "type" = 'task.focus_changed' ORDER BY "createdAt", "id"`, [id]);
  return rows.map((r) => r.meta);
}

/**
 * Start `work` and prove it is still waiting after `ms`. Returns it wrapped:
 * an async function returning the bare promise would make the caller's await
 * wait for it to settle, i.e. for the very lock the test is holding.
 */
async function blocked<T>(work: T | Promise<T>, ms = 300): Promise<{ pending: Promise<T> }> {
  let settled = false;
  const pending = Promise.resolve(work).finally(() => { settled = true; });
  pending.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, ms));
  assert.equal(settled, false, "the write waits for the lock");
  return { pending };
}

test("PATCH focus places tasks; the list and reorder routes read and replace the order", { skip }, async () => {
  const [a, b, c, d] = [await task(), await task("PLANNING"), await task("IN_PROGRESS"), await task("REVIEW")];
  await focusAll([a, b, c]);
  assert.deepEqual(await order(), [a, b, c]);
  assert.deepEqual(await ranks([a, b, c]), [1, 2, 3]);

  // on without placement leaves a focused task where it is.
  assert.equal((await patch(b, { focus: { on: true } })).status, 200);
  assert.deepEqual(await order(), [a, b, c]);

  const top = await patch(c, { focus: { on: true, placement: "top" } });
  assert.equal(top.status, 200);
  assert.equal(((await top.json()) as { focusRank: number }).focusRank, 1);
  assert.deepEqual(await order(), [c, a, b]);

  assert.equal((await patch(d, { focus: { on: true, placement: "before", anchorId: await shortIdOf(a) } })).status, 200);
  assert.deepEqual(await order(), [c, d, a, b]);
  assert.equal((await patch(c, { focus: { on: true, placement: "after", anchorId: b } })).status, 200);
  assert.deepEqual(await order(), [d, a, b, c]);
  assert.equal((await patch(a, { focus: { on: false } })).status, 200);
  assert.deepEqual(await order(), [d, b, c]);
  assert.deepEqual(await ranks([d, b, c, a]), [1, 2, 3, null]);
  assert.equal((await row(a)).focusedAt, null);

  const focusedList = (await (await request("GET", "?focused=true&limit=200")).json()) as { tasks: Array<{ id: string; focusRank: number }>; focusFilter: boolean };
  assert.deepEqual(focusedList.tasks.map((t) => t.id), [d, b, c]);
  assert.equal(focusedList.focusFilter, true);
  const backlog = (await (await request("GET", "?focused=false&sort=updated&limit=500")).json()) as { tasks: Array<{ id: string; focusRank: null }>; focusFilter: boolean };
  assert.ok(backlog.tasks.some((t) => t.id === a) && backlog.tasks.every((t) => t.focusRank === null));
  assert.equal(backlog.focusFilter, false);

  const reordered = await request("POST", "/focus/reorder", { orderedIds: [c, d, b] });
  assert.equal(reordered.status, 200);
  assert.deepEqual(await reordered.json(), { ok: true, focused: [c, d, b] });
  assert.deepEqual(await order(), [c, d, b]);
  assert.deepEqual(await focusActivities(c), [
    { from: null, to: 3, reason: "focus" },
    { from: 3, to: 1, reason: "focus", placement: "top" },
    { from: 1, to: 4, reason: "focus", placement: "after", anchorId: b },
    { from: 4, to: 3, reason: "shifted", byTaskId: a },
    { from: 3, to: 1, reason: "reorder" },
  ]);
});

test("focus-only PATCH writes no task columns: updatedAt stays, focusedAt is UTC and survives moves", { skip }, async () => {
  const [a, b] = [await task(), await task()];
  const before = await row(a);
  const beforeB = await row(b);
  const startedAt = Date.now();
  await focusAll([a, b]);
  const focused = await row(a);
  assert.deepEqual(focused.updatedAt, before.updatedAt);
  assert.ok(focused.focusedAt, "joining sets focusedAt");
  // EXTRACT(EPOCH) reads a timestamp without time zone as UTC, whatever the
  // session or process zone: a UTC value lands within seconds of now.
  const { rows: [{ epochMs }] } = await raw!.query<{ epochMs: number }>(
    `SELECT EXTRACT(EPOCH FROM "focusedAt") * 1000 AS "epochMs" FROM "AgentTask" WHERE "id" = $1`, [a]);
  assert.ok(Math.abs(Number(epochMs) - startedAt) < 60_000, `focusedAt is stored as UTC (off by ${Number(epochMs) - startedAt} ms)`);
  const viaPrisma = await prisma.agentTask.findUniqueOrThrow({ where: { id: a } });
  assert.ok(Math.abs(viaPrisma.focusedAt!.getTime() - startedAt) < 60_000, "Prisma reads the same instant");

  assert.equal((await patch(a, { focus: { on: true, placement: "bottom" } })).status, 200);
  const moved = await row(a);
  assert.deepEqual(moved.focusedAt, focused.focusedAt, "moving keeps focusedAt");
  assert.deepEqual(moved.updatedAt, before.updatedAt);
  assert.equal((await request("POST", "/focus/reorder", { orderedIds: [a, b] })).status, 200);
  assert.deepEqual((await row(b)).updatedAt, beforeB.updatedAt);
  assert.deepEqual((await row(a)).updatedAt, before.updatedAt, "reorder does not bump updatedAt");
});

test("every writer that finishes a task clears its focus (task write handler)", { skip }, async () => {
  const viaApi = await task("IN_PROGRESS");
  const viaDelete = await task();
  const viaStatus = await task();
  const [many1, many2] = [await task(), await task()];
  const viaRolledBack = await task();
  const viaSoftDelete = await task();
  const keeper = await task();
  const all = [viaApi, viaDelete, viaStatus, many1, many2, viaSoftDelete, viaRolledBack, keeper];
  await focusAll(all);

  assert.equal((await patch(viaApi, { status: "COMPLETED" })).status, 200);
  assert.equal((await request("DELETE", `/${viaDelete}`)).status, 200);
  assert.equal(await writeStatusAs(PG_USER, { taskId: viaStatus, data: { status: "FAILED", response: "gave up" } }), true);
  assert.deepEqual(await handler.TaskUpdateHandler.run(PG_USER, (ctx) => ctx.writeStatuses([
    { taskId: many1, data: { status: "COMPLETED" } }, { taskId: many2, data: { status: "CANCELLED" } },
  ])), [many1, many2]);
  assert.equal(await as.softDelete(viaSoftDelete), true);
  // A rolled-back finish leaves the rank and records nothing.
  await assert.rejects(handler.TaskUpdateHandler.run(PG_USER, async (ctx) => {
    await ctx.writeStatus({ taskId: viaRolledBack, data: { status: "CANCELLED" } });
    throw new Error("abort");
  }), /abort/);

  for (const id of all.slice(0, -2)) {
    const { focusRank, focusedAt } = await row(id);
    assert.deepEqual({ focusRank, focusedAt }, { focusRank: null, focusedAt: null }, id);
  }
  assert.deepEqual(await order(), [viaRolledBack, keeper]);
  assert.deepEqual((await focusActivities(viaApi)).at(-1), { from: 1, to: null, reason: "finished", status: "COMPLETED" });
  assert.deepEqual((await focusActivities(viaDelete)).at(-1), { from: 2, to: null, reason: "finished", status: "DELETED" });
  assert.deepEqual((await focusActivities(viaRolledBack)).length, 1, "only its join");

  // Open statuses keep focus.
  for (const status of ["PLANNING", "REFINED", "IN_PROGRESS", "REVIEW", "BUG", "QUEUED"]) {
    await setStatus(keeper, status);
    assert.notEqual((await row(keeper)).focusRank, null, status);
  }
});

test("a finished task cannot be focused: combined or later writes are 409 with nothing written", { skip }, async () => {
  const [a, b] = [await task("IN_PROGRESS"), await task()];
  await focusAll([b]);
  const before = await row(a);
  const combined = await patch(a, { status: "COMPLETED", focus: { on: true } });
  assert.equal(combined.status, 409);
  assert.deepEqual(await combined.json(), { error: "A COMPLETED task cannot be focused", focused: [b] });
  assert.deepEqual(await row(a), before, "the task was not completed");

  await setStatus(a, "FAILED");
  const later = await patch(a, { focus: { on: true, placement: "top" } });
  assert.equal(later.status, 409);
  assert.deepEqual(((await later.json()) as { focused: string[] }).focused, [b]);
  assert.deepEqual(await order(), [b]);
  // Unfocusing a finished task is a harmless no-op.
  assert.equal((await patch(a, { focus: { on: false } })).status, 200);
  assert.deepEqual(await focusActivities(a), []);
});

test("a stale or unknown anchor is 409 with the current order; nothing moves", { skip }, async () => {
  const [a, b, c] = [await task(), await task(), await task()];
  await focusAll([a, b]);
  for (const anchorId of [c, await shortIdOf(c), "TASK-999999", "no-such-id"]) {
    const response = await patch(a, { focus: { on: true, placement: "after", anchorId } });
    assert.equal(response.status, 409, anchorId);
    assert.deepEqual(await response.json(), { error: "focus.anchorId is not a focused task", focused: [a, b] });
  }
  // A combined write is all-or-nothing: the status change rolls back too.
  assert.equal((await patch(c, { status: "IN_PROGRESS", focus: { on: true, placement: "before", anchorId: "TASK-999999" } })).status, 409);
  assert.equal((await row(c)).status, "QUEUED");
  assert.deepEqual(await order(), [a, b]);
});

test("moving one task keeps everyone else's relative order, and closes rank gaps", { skip }, async () => {
  const ids = [await task(), await task(), await task(), await task(), await task()];
  const [a, b, c, d, e] = ids;
  await focusAll([a, b, c, d]);
  // A finished task leaves a gap (ranks 1,3,4) that the next write closes.
  await setStatus(b, "COMPLETED");
  assert.deepEqual(await ranks([a, c, d]), [1, 3, 4]);
  assert.equal((await patch(e, { focus: { on: true, placement: "before", anchorId: c } })).status, 200);
  assert.deepEqual(await order(), [a, e, c, d]);
  assert.deepEqual(await ranks([a, e, c, d]), [1, 2, 3, 4]);
  // Equal ranks (never written by the API) still read in a stable order.
  await raw!.query(`UPDATE "AgentTask" SET "focusRank" = 7 WHERE "id" = ANY($1)`, [[c, d]]);
  assert.equal((await patch(a, { focus: { on: true, placement: "bottom" } })).status, 200);
  assert.deepEqual(await ranks([e, c, d, a]), [1, 2, 3, 4]);
});

test("reorder needs exactly the focused set: mismatch 409, repeats and bad bodies 400", { skip }, async () => {
  const [a, b, c] = [await task(), await task(), await task()];
  await focusAll([a, b]);
  for (const orderedIds of [[a], [a, b, c], [a, c], []]) {
    const response = await request("POST", "/focus/reorder", { orderedIds });
    assert.equal(response.status, 409, JSON.stringify(orderedIds));
    assert.deepEqual(((await response.json()) as { focused: string[] }).focused, [a, b]);
  }
  for (const body of [{ orderedIds: [a, a] }, { orderedIds: a }, { orderedIds: [1, 2] }, {}]) {
    assert.equal((await request("POST", "/focus/reorder", body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await order(), [a, b]);
  // A no-op reorder records nothing.
  const before = (await focusActivities(a)).length;
  assert.equal((await request("POST", "/focus/reorder", { orderedIds: [a, b] })).status, 200);
  assert.equal((await focusActivities(a)).length, before);
});

test("a terminal write holding the row makes a racing reorder see the finished task gone (409)", { skip }, async () => {
  const [a, b, c] = [await task(), await task(), await task()];
  await focusAll([a, b, c]);
  // Another writer finishes b and holds its row (as the handler would write it).
  await raw!.query("BEGIN");
  await raw!.query(`UPDATE "AgentTask" SET "status" = 'COMPLETED', "focusRank" = NULL, "focusedAt" = NULL WHERE "id" = $1`, [b]);
  const { pending: racing } = await blocked(handler.TaskUpdateHandler.run(PG_USER, (ctx) => ctx.reorderFocus([c, b, a])));
  await raw!.query("COMMIT");
  await assert.rejects(racing, (err: unknown) =>
    err instanceof handler.FocusConflictError && JSON.stringify(err.focused) === JSON.stringify([a, c]));
  assert.deepEqual(await order(), [a, c]);
});

test("a terminal write racing a focus write lands after it and still clears the rank", { skip }, async () => {
  const [a, b] = [await task(), await task()];
  await focusAll([a, b]);
  // A focus writer holds the lock and the focused rows.
  await raw!.query("BEGIN");
  await raw!.query(`SELECT pg_advisory_xact_lock(1380, 1)`);
  await raw!.query(`SELECT "id" FROM "AgentTask" WHERE "focusRank" IS NOT NULL FOR UPDATE`);
  const { pending: finishing } = await blocked(setStatus(b, "COMPLETED"));
  await raw!.query(`UPDATE "AgentTask" SET "focusRank" = CASE "id" WHEN $1 THEN 1 ELSE 2 END WHERE "id" = ANY($2)`, [b, [a, b]]);
  await raw!.query("COMMIT");
  await finishing;
  assert.deepEqual(await row(b).then(({ status, focusRank }) => ({ status, focusRank })), { status: "COMPLETED", focusRank: null });
  assert.deepEqual(await order(), [a]);
});

test("the advisory lock serializes focus writers, including a task joining the order", { skip }, async () => {
  const joiner = await task();
  await raw!.query("BEGIN");
  await raw!.query(`SELECT pg_advisory_xact_lock(1380, 1)`);
  // No row of the focused set is locked, and the joiner is not in it yet:
  // only the advisory lock can hold this write.
  const { pending: joining } = await blocked(patch(joiner, { focus: { on: true } }));
  await raw!.query("COMMIT");
  assert.equal((await joining).status, 200);
  assert.deepEqual(await order(), [joiner]);
});

test("concurrent joins and moves leave a dense order with no duplicate ranks", { skip }, async () => {
  const ids: string[] = [];
  for (let i = 0; i < 12; i += 1) ids.push(await task());
  const responses = await Promise.all(ids.map((id, i) =>
    patch(id, { focus: { on: true, placement: i % 2 ? "top" : "bottom" } })));
  assert.deepEqual(responses.map((r) => r.status), ids.map(() => 200));
  const mixed = await Promise.all([
    ...ids.slice(0, 4).map((id) => patch(id, { focus: { on: true, placement: "top" } })),
    ...ids.slice(4, 6).map((id) => patch(id, { focus: { on: false } })),
    ...ids.slice(6, 8).map((id) => patch(id, { status: "COMPLETED" })),
  ]);
  assert.deepEqual(mixed.map((r) => r.status), mixed.map(() => 200));
  const { rows } = await raw!.query<{ focusRank: number }>(
    `SELECT "focusRank" FROM "AgentTask" WHERE "focusRank" IS NOT NULL ORDER BY "focusRank"`);
  // The last writer renumbered everything 1..n unless a finish left one gap.
  const stored = rows.map((r) => r.focusRank);
  assert.equal(new Set(stored).size, stored.length, `no duplicate ranks: ${stored}`);
  assert.equal(stored.length, 8, "12 joined, 2 unfocused, 2 finished");
  assert.deepEqual(new Set(await order()), new Set([...ids.slice(0, 4), ...ids.slice(8)]));
});

test("empty focused lists still echo the applied filter; every row's focusRank matches it", { skip }, async () => {
  type ListBody = { tasks: Array<Record<string, unknown>>; total: number; focusFilter: boolean | null; archiveFilter: boolean | null };
  const list = async (query: string) => {
    const response = await request("GET", query);
    assert.equal(response.status, 200);
    return (await response.json()) as ListBody;
  };
  assert.deepEqual(await order(), []);
  assert.deepEqual(await list("?focused=true&sort=focus"), { tasks: [], total: 0, focusFilter: true, archiveFilter: null });
  assert.deepEqual(await list("?focused=false&sort=updated&q=no-task-matches-this"), { tasks: [], total: 0, focusFilter: false, archiveFilter: null });

  const [a, b] = [await task(), await task()];
  await focusAll([a]);
  const focused = await list("?focused=true&sort=focus&limit=500");
  assert.ok(focused.tasks.length > 0 && focused.tasks.every((t) => "focusRank" in t && t.focusRank !== null));
  const backlog = await list("?focused=false&sort=updated&limit=500");
  assert.ok(backlog.tasks.some((t) => t.id === b));
  assert.ok(backlog.tasks.every((t) => "focusRank" in t && t.focusRank === null && t.id !== a));
});

async function focusAudits(id: string) {
  const { rows } = await raw!.query<{ actorType: string; actorId: string | null; meta: Record<string, unknown> }>(
    `SELECT "actorType", "actorId", "meta" FROM "AgentActivity" WHERE "taskId" = $1 AND "type" = 'task.focus_changed'
     ORDER BY "createdAt", "id"`, [id]);
  return rows;
}
const finished = (from: number, status: string) => ({ from, to: null, reason: "finished", status });

test("a PATCH focus move audits every task it shifted, each naming the PATCH's actor (Codex r1 B1)", { skip }, async () => {
  const [a, b, c] = [await task(), await task(), await task()];
  await focusAll([a, b, c]);
  const move = (id: string, op: unknown) => request("PATCH", `/${id}`, { focus: op }, asBot);
  // After focusAll's own join audit, every row below is the bot's.
  const audits = async (id: string) => {
    const rows = await focusAudits(id);
    for (const r of rows.slice(1)) assert.deepEqual([r.actorType, r.actorId], ["bot", "pg-bot"], id);
    return rows.slice(1).map((r) => r.meta);
  };

  // A1 B2 C3; C to the top shifts A and B down.
  assert.equal((await move(c, { on: true, placement: "top" })).status, 200);
  assert.deepEqual(await order(), [c, a, b]);
  // Unfocusing the top task moves the rest up.
  assert.equal((await move(c, { on: false })).status, 200);
  // An anchor move past one task shifts only that one.
  assert.equal((await move(a, { on: true, placement: "after", anchorId: b })).status, 200);
  assert.deepEqual(await order(), [b, a]);
  // A no-op records nothing for anyone.
  assert.equal((await move(b, { on: true })).status, 200);

  assert.deepEqual(await audits(c), [
    { from: 3, to: 1, reason: "focus", placement: "top" },
    { from: 1, to: null, reason: "focus" },
  ]);
  assert.deepEqual(await audits(a), [
    { from: 1, to: 2, reason: "shifted", byTaskId: c },
    { from: 2, to: 1, reason: "shifted", byTaskId: c },
    { from: 1, to: 2, reason: "focus", placement: "after", anchorId: b },
  ]);
  assert.deepEqual(await audits(b), [
    { from: 2, to: 3, reason: "shifted", byTaskId: c },
    { from: 3, to: 2, reason: "shifted", byTaskId: c },
    { from: 2, to: 1, reason: "shifted", byTaskId: a },
  ]);
});

test("system writers that finish a focused task audit the cleared rank, attributed, with the write", { skip }, async () => {
  const [failed, completed, deleted, idle] = [await task("IN_PROGRESS"), await task("IN_PROGRESS"), await task(), await task("IN_PROGRESS")];
  await focusAll([failed, completed, deleted]);
  await as.systemFinish(failed, "FAILED", "dispatch failed");
  assert.equal(await as.cronCompletion(completed, "done"), true);
  await as.softDelete(deleted);
  await as.systemFinish(idle, "FAILED", "never focused");

  for (const id of [failed, completed, deleted, idle]) assert.equal((await row(id)).focusRank, null, id);
  assert.deepEqual((await focusAudits(failed)).at(-1), { actorType: "system", actorId: "task-dispatch", meta: finished(1, "FAILED") });
  assert.deepEqual((await focusAudits(completed)).at(-1), { actorType: "cron", actorId: "project-manager", meta: finished(2, "COMPLETED") });
  assert.deepEqual((await focusAudits(deleted)).at(-1), { actorType: "user", actorId: "pg-test", meta: finished(3, "DELETED") });
  assert.deepEqual(await focusAudits(idle), [], "an unfocused task records no focus change");
});

test("writeStatus: a missed guard writes nothing, a rolled-back write leaves no audit, open statuses keep focus", { skip }, async () => {
  const [a, b, c] = [await task("IN_PROGRESS"), await task("IN_PROGRESS"), await task("IN_PROGRESS")];
  await focusAll([a, b, c]);
  const actor = { actorType: "system", actorId: "pg-test" } as const;
  assert.equal(await writeStatusAs(actor, { taskId: a, data: { status: "FAILED" }, guard: { status: "PLANNING" } }), false);
  await assert.rejects(handler.TaskUpdateHandler.run(actor, async (ctx) => {
    assert.equal(await ctx.writeStatus({ taskId: b, data: { status: "CANCELLED" } }), true);
    throw new Error("abort");
  }), /abort/);
  assert.equal(await writeStatusAs(actor, { taskId: c, data: { status: "QUEUED" } }), true);
  assert.deepEqual(await Promise.all([a, b, c].map(async (id) => (await row(id)).status)), ["IN_PROGRESS", "IN_PROGRESS", "QUEUED"]);
  assert.deepEqual(await order(), [a, b, c]);
  for (const id of [a, b, c]) assert.equal((await focusAudits(id)).filter((r) => r.meta.reason === "finished").length, 0, id);
  assert.equal(await writeStatusAs(actor, { taskId: "missing", data: { status: "FAILED" } }), false);
});

test("a system finish waits on a focus writer's row lock and audits the rank that writer committed", { skip }, async () => {
  const [a, b] = [await task(), await task("IN_PROGRESS")];
  await focusAll([a, b]);
  await raw!.query("BEGIN");
  await raw!.query(`SELECT pg_advisory_xact_lock(1380, 1)`);
  await raw!.query(`SELECT "id" FROM "AgentTask" WHERE "focusRank" IS NOT NULL FOR UPDATE`);
  const { pending } = await blocked(as.systemFinish(b, "FAILED", "dispatch failed"));
  await raw!.query(`UPDATE "AgentTask" SET "focusRank" = CASE "id" WHEN $1 THEN 1 ELSE 2 END WHERE "id" = ANY($2)`, [b, [a, b]]);
  await raw!.query("COMMIT");
  await pending;
  assert.deepEqual((await focusAudits(b)).at(-1)?.meta, finished(1, "FAILED"), "the rank read under the lock, not before it");
  assert.deepEqual(await order(), [a]);
});

// ── Archive ────────────────────────────────────────────────────────────────

async function archivedAt(id: string): Promise<Date | null> {
  return (await prisma.agentTask.findUniqueOrThrow({ where: { id } })).archivedAt;
}

async function archiveAudits(id: string) {
  const { rows } = await raw!.query<{ actorType: string; actorId: string | null; meta: Record<string, unknown> }>(
    `SELECT "actorType", "actorId", "meta" FROM "AgentActivity" WHERE "taskId" = $1 AND "type" = 'task.archive_changed'
     ORDER BY "createdAt", "id"`, [id]);
  return rows;
}

const asBot = { "x-agent-bot-id": "pg-bot" };

test("PATCH archived archives a finished task without bumping updatedAt; re-archive keeps it; unarchive clears; each real change is audited", { skip }, async () => {
  const a = await task("COMPLETED");
  const before = await row(a);
  const startedAt = Date.now();
  const archived = await patch(a, { archived: true });
  assert.equal(archived.status, 200);
  const body = await archived.json() as { archivedAt: string | null };
  const first = await archivedAt(a);
  assert.ok(first && Math.abs(first.getTime() - startedAt) < 60_000, "archivedAt is stored as UTC now");
  assert.equal(body.archivedAt, first.toISOString(), "the PATCH response carries archivedAt");
  assert.deepEqual((await row(a)).updatedAt, before.updatedAt, "archiving is curation: updatedAt stays");

  // Re-archiving, even with a move to another finished status, keeps the first archivedAt and records nothing new.
  assert.equal((await request("PATCH", `/${a}`, { archived: true, status: "FAILED" }, asBot)).status, 200);
  assert.deepEqual(await archivedAt(a), first);
  assert.equal((await row(a)).status, "FAILED");

  assert.equal((await request("PATCH", `/${a}`, { archived: false }, asBot)).status, 200);
  assert.equal(await archivedAt(a), null);
  assert.equal((await patch(a, { archived: false })).status, 200, "unarchiving an unarchived task is a no-op");

  assert.deepEqual((await archiveAudits(a)).map((r) => [r.actorType, r.actorId, r.meta]), [
    ["user", null, { from: null, to: first.toISOString(), reason: "archive", status: "COMPLETED" }],
    ["bot", "pg-bot", { from: first.toISOString(), to: null, reason: "unarchive", status: "FAILED" }],
  ]);
});

test("only a task left COMPLETED, FAILED or CANCELLED archives: anything else is 400 with nothing written", { skip }, async () => {
  for (const status of ["QUEUED", "IN_PROGRESS", "REVIEW", "BLOCKED", "BUG", "DELETED"]) {
    const t = await task(status);
    const res = await patch(t, { archived: true });
    assert.equal(res.status, 400, status);
    assert.match((await res.json() as { error: string }).error, /can be archived/);
    assert.equal(await archivedAt(t), null, status);
    // Unarchiving an open task is an idempotent no-op.
    assert.equal((await patch(t, { archived: false })).status, 200, status);
    assert.deepEqual(await archiveAudits(t), [], status);
  }
  const done = await task("COMPLETED");
  for (const archived of ["yes", 1, null]) assert.equal((await patch(done, { archived })).status, 400, String(archived));
  // Combined with a status: the resulting status decides.
  assert.equal((await patch(done, { archived: true, status: "QUEUED" })).status, 400);
  assert.equal((await row(done)).status, "COMPLETED", "a rejected PATCH writes nothing");
  const doing = await task("IN_PROGRESS");
  assert.equal((await patch(doing, { status: "CANCELLED", archived: true })).status, 200);
  assert.deepEqual([(await row(doing)).status, (await archivedAt(doing)) !== null], ["CANCELLED", true]);
});

test("any status that cannot be archived clears archivedAt, audited for the writer", { skip }, async () => {
  const [viaPatch, viaClaim, viaDelete, viaRelease, viaReview, stays] =
    [await task("COMPLETED"), await task("FAILED"), await task("CANCELLED"), await task("COMPLETED"), await task("COMPLETED"), await task("COMPLETED")];
  for (const id of [viaPatch, viaClaim, viaDelete, viaRelease, viaReview, stays]) assert.equal((await patch(id, { archived: true })).status, 200);
  const at = async (id: string) => (await archivedAt(id))!.toISOString();
  const stamps = Object.fromEntries(await Promise.all([viaPatch, viaClaim, viaDelete, viaRelease, viaReview].map(async (id) => [id, await at(id)])));

  assert.equal((await request("PATCH", `/${viaPatch}`, { status: "QUEUED" }, asBot)).status, 200);
  await as.dispatchClaim(viaClaim, "pg-bot", { actorType: "user", actorId: "pg-user" });
  await as.softDelete(viaDelete, { actorType: "user", actorId: "pg-user" });
  await as.dispatchRelease(viaRelease);
  await as.systemFinish(viaReview, "REVIEW", "reviewed");
  assert.equal((await patch(stays, { status: "FAILED" })).status, 200, "a move between finished statuses keeps it");

  for (const id of [viaPatch, viaClaim, viaDelete, viaRelease, viaReview]) assert.equal(await archivedAt(id), null, id);
  assert.notEqual(await archivedAt(stays), null);
  const reopened = async (id: string) => (await archiveAudits(id)).at(-1);
  const meta = (id: string, status: string) => ({ from: stamps[id], to: null, reason: "status", status });
  assert.deepEqual(await reopened(viaPatch), { actorType: "bot", actorId: "pg-bot", meta: meta(viaPatch, "QUEUED") });
  assert.deepEqual(await reopened(viaClaim), { actorType: "user", actorId: "pg-user", meta: meta(viaClaim, "IN_PROGRESS") });
  assert.deepEqual(await reopened(viaDelete), { actorType: "user", actorId: "pg-user", meta: meta(viaDelete, "DELETED") });
  assert.deepEqual(await reopened(viaRelease), { actorType: "cron", actorId: "project-manager", meta: meta(viaRelease, "QUEUED") });
  assert.deepEqual(await reopened(viaReview), { actorType: "system", actorId: "task-dispatch", meta: meta(viaReview, "REVIEW") });
  assert.equal((await archiveAudits(stays)).length, 1, "only the archive itself");
  // A planning claim reopens an archived task too (the guard test keeps every writer on this path).
  const direct = await task("COMPLETED");
  assert.equal((await patch(direct, { archived: true })).status, 200);
  await setStatus(direct, "PLANNING");
  assert.equal(await archivedAt(direct), null);
});

test("TASK-1413: a user close archives in the same write; a bot or header-less close does not; reopening clears it", { skip }, async () => {
  const asUser = { "x-test-entity": "pg-user" };
  const [byUser, byBot, anon] = [await task("IN_PROGRESS"), await task("IN_PROGRESS"), await task("IN_PROGRESS")];
  assert.equal((await request("PATCH", `/${byUser}`, { status: "COMPLETED" }, asUser)).status, 200);
  assert.equal((await request("PATCH", `/${byBot}`, { status: "COMPLETED" }, asBot)).status, 200);
  assert.equal((await patch(anon, { status: "COMPLETED" })).status, 200);
  assert.equal(await archivedAt(anon), null, "a header-less close (bot without bot_id) stays in Done");
  const stamp = await archivedAt(byUser);
  assert.notEqual(stamp, null, "user close archived");
  assert.equal(await archivedAt(byBot), null, "bot close stays in Done for review");
  assert.deepEqual((await archiveAudits(byUser)).map((r) => [r.actorType, (r.meta as { reason: string }).reason]), [["user", "close"]]);
  assert.equal((await patch(byUser, { status: "QUEUED" })).status, 200);
  assert.equal(await archivedAt(byUser), null, "reopen clears archivedAt");
  const keep = await task("IN_PROGRESS");
  assert.equal((await request("PATCH", `/${keep}`, { status: "COMPLETED", archived: false }, asUser)).status, 200);
  assert.equal(await archivedAt(keep), null, "an explicit archived=false wins");
});

test("TASK-1413 review: a close by the picked user on the LAN dev host (no identity proxy) archives", { skip }, async () => {
  const picked = await task("REVIEW");
  assert.equal((await request("PATCH", `/${picked}`, { status: "COMPLETED" }, { "x-test-picked-user": "pg-user" })).status, 200);
  assert.notEqual(await archivedAt(picked), null, "the dev popup's Approve archives");
  assert.deepEqual((await archiveAudits(picked)).map((r) => [r.actorType, r.actorId]), [["user", "pg-user"]]);
});

test("an archive racing a reopen waits on the row and then sees the open status (409)", { skip }, async () => {
  const t = await task("COMPLETED");
  await raw!.query("BEGIN");
  await raw!.query(`UPDATE "AgentTask" SET "status" = 'QUEUED' WHERE "id" = $1`, [t]);
  const { pending } = await blocked(patch(t, { archived: true }));
  await raw!.query("COMMIT");
  const res = await pending;
  assert.equal(res.status, 409);
  assert.match((await res.json() as { error: string }).error, /can be archived/);
  assert.equal(await archivedAt(t), null);
  assert.deepEqual(await archiveAudits(t), []);
});

test("the list includes archived tasks by default, filters on ?archived= and always echoes archiveFilter", { skip }, async () => {
  const [archived, open] = [await task("COMPLETED"), await task("COMPLETED")];
  assert.equal((await patch(archived, { archived: true })).status, 200);
  const list = async (query: string) => {
    const res = await request("GET", query);
    assert.equal(res.status, 200, query);
    return res.json() as Promise<{ tasks: Array<{ id: string; archivedAt: string | null }>; archiveFilter: boolean | null }>;
  };
  const all = await list("?limit=500");
  assert.equal(all.archiveFilter, null);
  assert.ok([archived, open].every((id) => all.tasks.some((t) => t.id === id)), "archived tasks stay in the default list");
  assert.ok(all.tasks.every((t) => "archivedAt" in t), "every row carries archivedAt");
  const yes = await list("?archived=true&limit=500");
  assert.equal(yes.archiveFilter, true);
  assert.ok(yes.tasks.some((t) => t.id === archived) && yes.tasks.every((t) => t.archivedAt !== null));
  const no = await list("?archived=false&limit=500");
  assert.equal(no.archiveFilter, false);
  assert.ok(no.tasks.some((t) => t.id === open) && no.tasks.every((t) => t.archivedAt === null));
  const none = await list("?archived=true&status=QUEUED");
  assert.deepEqual([none.tasks, none.archiveFilter], [[], true], "an empty list still echoes the filter");
  assert.equal((await request("GET", "?archived=yes")).status, 400);
});

// ── Cron planning claims (Codex r1 B2) ──────────────────────────────────────

test("cron planning claims and releases only tasks still in that state; a finished, archived task stands", { skip }, async () => {
  seq += 1;
  const project = `p1380-${seq}`;
  await raw!.query(`INSERT INTO "AgentProject" ("id","name","updatedAt") VALUES ($1,$1,now())`, [project]);
  const [a, b, moved] = [await task(), await task(), await task()];
  await raw!.query(`UPDATE "AgentTask" SET "projectId" = $1, "planned" = false WHERE "id" = ANY($2)`, [project, [a, b, moved]]);

  // Someone finished `moved` after the cron read it: the claim skips it.
  assert.equal((await patch(moved, { status: "COMPLETED", archived: true })).status, 200);
  assert.deepEqual(await as.planningClaim([a, b, moved], project, "pg-pm"), [a, b]);
  assert.deepEqual([(await row(a)).status, (await row(b)).status, (await row(moved)).status], ["PLANNING", "PLANNING", "COMPLETED"]);

  // While the nudge is in flight, a user completes and archives `a`; then the
  // nudge fails. The rollback releases only `b`, which still holds the claim.
  assert.equal((await patch(a, { status: "COMPLETED", archived: true })).status, 200);
  assert.deepEqual(await as.planningRelease([a, b], "pg-pm"), [b]);
  assert.equal((await row(a)).status, "COMPLETED");
  assert.notEqual(await archivedAt(a), null, "the rollback does not reopen or unarchive it");
  assert.deepEqual((await archiveAudits(a)).map((r) => r.meta.reason), ["archive"], "no silent archive change");
  assert.equal((await row(b)).status, "QUEUED");
  // Another bot's claim is not this rollback's to release.
  assert.deepEqual(await as.planningClaim([b], project, "other-pm"), [b]);
  assert.deepEqual(await as.planningRelease([b], "pg-pm"), []);
  assert.equal((await row(b)).status, "PLANNING");
});

test("a planning claim that fails part way keeps none of its claims (Codex r2)", { skip }, async () => {
  seq += 1;
  const project = `p1380-${seq}`;
  const pm = `pg-pm-${seq}`;
  await raw!.query(`INSERT INTO "AgentProject" ("id","name","updatedAt") VALUES ($1,$1,now())`, [project]);
  const [a, b] = [await task(), await task()];
  await raw!.query(`UPDATE "AgentTask" SET "projectId" = $1, "planned" = false WHERE "id" = ANY($2)`, [project, [a, b]]);
  const fn = `t1380_fail_${seq}`;
  await raw!.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW."id" = '${b}' AND NEW."status" = 'PLANNING' THEN RAISE EXCEPTION 'injected claim failure'; END IF; RETURN NEW; END $$`);
  await raw!.query(`CREATE TRIGGER ${fn} BEFORE UPDATE ON "AgentTask" FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  try {
    // a is claimed first, then b's write fails: a must not stay PLANNING,
    // or findActivePlanningTask would skip this bot on every later pass.
    await assert.rejects(as.planningClaim([a, b], project, pm), /injected claim failure/);
  } finally {
    await raw!.query(`DROP TRIGGER ${fn} ON "AgentTask"`);
    await raw!.query(`DROP FUNCTION ${fn}()`);
  }
  assert.deepEqual([(await row(a)).status, (await row(b)).status], ["QUEUED", "QUEUED"]);
  assert.equal(await store.findActivePlanningTask(pm), null);
  assert.deepEqual(await as.planningClaim([a, b], project, pm), [a, b], "the next pass claims both");
});

test("a planning rollback racing a user's completion waits on the row, then leaves the completed task alone", { skip }, async () => {
  seq += 1;
  const project = `p1380-${seq}`;
  await raw!.query(`INSERT INTO "AgentProject" ("id","name","updatedAt") VALUES ($1,$1,now())`, [project]);
  const t = await task();
  await raw!.query(`UPDATE "AgentTask" SET "projectId" = $1, "planned" = false WHERE "id" = $2`, [project, t]);
  assert.deepEqual(await as.planningClaim([t], project, "pg-pm"), [t]);

  await raw!.query("BEGIN");
  await raw!.query(`UPDATE "AgentTask" SET "status" = 'COMPLETED', "archivedAt" = now() AT TIME ZONE 'UTC' WHERE "id" = $1`, [t]);
  const { pending } = await blocked(as.planningRelease([t], "pg-pm"));
  await raw!.query("COMMIT");
  assert.deepEqual(await pending, []);
  assert.equal((await row(t)).status, "COMPLETED");
  assert.notEqual(await archivedAt(t), null);
  assert.deepEqual(await archiveAudits(t), []);
});
