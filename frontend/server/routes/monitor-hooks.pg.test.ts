// TASK-1712 slice 2: the heartbeat ping hook and token rotation on the real
// migrations. Uses pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY
// cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";

let db: PgTestDatabase | undefined;
let hooks: typeof import("./monitor-hooks");
let heartbeat: typeof import("../lib/monitorHeartbeat");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1712hb");
  process.env.DATABASE_URL = db.url;
  hooks = await import("./monitor-hooks");
  heartbeat = await import("../lib/monitorHeartbeat");
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("../lib/prisma");
  await prisma.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  await db!.raw.query(`DELETE FROM "HealthCheck"`);
  await db!.raw.query(
    `INSERT INTO "HealthCheck" (id, slug, name, kind, target, config) VALUES
     ('hb1', 'backup.nightly', 'Backup', 'heartbeat', 'nightly backup', '{"heartbeat":{"periodSeconds":3600}}'),
     ('web1', 'web', 'Web', 'http', 'http://web/health', '{}')`,
  );
});

const ping = (id: string, init: { bearer?: string; query?: string } = {}) =>
  hooks.monitorHookRoutes.request(`/api/hooks/monitors/${id}/ping${init.query ? `?token=${init.query}` : ""}`, {
    method: "POST",
    headers: init.bearer ? { authorization: `Bearer ${init.bearer}` } : {},
  });

async function lastPing(): Promise<Date | null> {
  return (await db!.raw.query(`SELECT "lastPingAt" FROM "MonitorHeartbeat" WHERE "checkId" = 'hb1'`)).rows[0]?.lastPingAt ?? null;
}

test("rotate returns a token once, stores only its hash, and the ping records with it", { skip }, async () => {
  const token = await heartbeat.rotateHeartbeatToken("hb1");
  assert.ok(token && token.length >= 40);
  const stored = (await db!.raw.query(`SELECT "tokenHash" FROM "MonitorHeartbeat"`)).rows[0].tokenHash;
  assert.notEqual(stored, token);
  assert.equal(stored, heartbeat.hashHeartbeatToken(token!));
  assert.equal((await ping("hb1", { bearer: token! })).status, 200);
  assert.ok(await lastPing());
});

test("the query-string token works for header-less senders", { skip }, async () => {
  const token = await heartbeat.rotateHeartbeatToken("hb1");
  assert.equal((await ping("hb1", { query: token! })).status, 200);
});

test("a wrong or rotated-away token is refused and records nothing", { skip }, async () => {
  const old = await heartbeat.rotateHeartbeatToken("hb1");
  await heartbeat.rotateHeartbeatToken("hb1");
  assert.equal((await ping("hb1", { bearer: old! })).status, 401);
  assert.equal((await ping("hb1", { bearer: "guess" })).status, 401);
  assert.equal((await ping("hb1")).status, 401);
  assert.equal(await lastPing(), null);
});

test("unknown, disabled and non-heartbeat checks are all 404", { skip }, async () => {
  assert.equal(await heartbeat.rotateHeartbeatToken("web1"), null);
  assert.equal((await ping("nope", { bearer: "x" })).status, 404);
  assert.equal((await ping("web1", { bearer: "x" })).status, 404);
  const token = await heartbeat.rotateHeartbeatToken("hb1");
  await db!.raw.query(`UPDATE "HealthCheck" SET enabled = false WHERE id = 'hb1'`);
  assert.equal((await ping("hb1", { bearer: token! })).status, 404);
});

test("observeHeartbeat reads the stored row; deleting the check removes it", { skip }, async () => {
  const config = { heartbeat: { periodSeconds: 3600 } };
  assert.match((await heartbeat.observeHeartbeat("hb1", config)).reason!, /no ping token/);
  const token = await heartbeat.rotateHeartbeatToken("hb1");
  await ping("hb1", { bearer: token! });
  assert.equal((await heartbeat.observeHeartbeat("hb1", config)).status, "ok");
  await db!.raw.query(`DELETE FROM "HealthCheck" WHERE id = 'hb1'`);
  assert.equal((await db!.raw.query(`SELECT count(*)::int AS n FROM "MonitorHeartbeat"`)).rows[0].n, 0);
});
