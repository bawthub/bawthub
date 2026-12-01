// TASK-1712 slice 1: monitor state and episodes on the real migrations.
// Episodes survive a "restart" (state is read back from the DB), and two
// writers racing one check can't open two episodes. Uses pgTestDatabase.ts:
// set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let monitors: typeof import("./monitors");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1712");
  process.env.DATABASE_URL = db.url;
  monitors = await import("./monitors");
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  await db!.raw.query(`DELETE FROM "MonitorEpisode"`);
  await db!.raw.query(`DELETE FROM "MonitorState"`);
});

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
const obs = (status: "ok" | "down", reason: string | null = status === "down" ? "HTTP 503" : null) =>
  ({ slug: "svc.a", status, reason, config: {} });

async function episodes() {
  return (await db!.raw.query(`SELECT "openSlug", "closedAt", "firstError", "lastError" FROM "MonitorEpisode" ORDER BY "openedAt"`)).rows;
}

test("an outage opens one episode, updates its last error, and closes on recovery", { skip }, async () => {
  for (const [i, o] of [obs("down"), obs("down"), obs("down"), obs("down", "timed out")].entries()) await monitors.recordObservation(o, at(i));
  let rows = await episodes();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].openSlug, rows[0].firstError, rows[0].lastError], ["svc.a", "HTTP 503", "timed out"]);
  await monitors.recordObservation(obs("ok"), at(4));
  await monitors.recordObservation(obs("ok"), at(5));
  rows = await episodes();
  assert.equal(rows[0].openSlug, null);
  assert.ok(rows[0].closedAt);
  const since = await monitors.monitorSince(["svc.a"]);
  assert.deepEqual([since.get("svc.a")?.state, since.get("svc.a")?.since.getTime()], ["up", at(5).getTime()]);
});

test("damping state persists across process restarts (read from the DB, not memory)", { skip }, async () => {
  await monitors.recordObservation(obs("down"), at(0));
  await monitors.recordObservation(obs("down"), at(1));
  const state = (await db!.raw.query(`SELECT state, streak FROM "MonitorState"`)).rows[0];
  assert.deepEqual([state.state, state.streak], ["up", 2]);
  assert.equal(await monitors.recordObservation(obs("down"), at(2)), "open");
});

test("concurrent writers can't double-open", { skip }, async () => {
  await monitors.recordObservation(obs("down"), at(0));
  await monitors.recordObservation(obs("down"), at(1));
  const results = await Promise.all([monitors.recordObservation(obs("down"), at(2)), monitors.recordObservation(obs("down"), at(2))]);
  assert.equal(results.filter((r) => r === "open").length, 1, JSON.stringify(results));
  assert.equal((await episodes()).length, 1);
});

test("an older observation finishing late is rejected and moves nothing back", { skip }, async () => {
  const quick = { failAfter: 1, recoverAfter: 1 };
  assert.equal(await monitors.recordObservation({ ...obs("ok"), config: quick }, at(20)), null);
  assert.equal(await monitors.recordObservation({ ...obs("down"), config: quick }, at(10)), "stale");
  assert.equal(await monitors.recordObservation({ ...obs("down"), config: quick }, at(20)), "stale");
  // Read through Prisma: the column is timestamp-without-zone UTC.
  const { prisma } = await import("./prisma");
  const state = await prisma.monitorState.findUniqueOrThrow({ where: { slug: "svc.a" } });
  assert.deepEqual([state.state, state.checkedAt.getTime()], ["up", at(20).getTime()]);
  assert.equal((await episodes()).length, 0);
});

test("the unique openSlug rejects a second open episode at the database", { skip }, async () => {
  await db!.raw.query(`INSERT INTO "MonitorEpisode" (id, slug, "openSlug") VALUES ('e1', 'svc.a', 'svc.a')`);
  await assert.rejects(db!.raw.query(`INSERT INTO "MonitorEpisode" (id, slug, "openSlug") VALUES ('e2', 'svc.a', 'svc.a')`));
  await db!.raw.query(`INSERT INTO "MonitorEpisode" (id, slug, "openSlug", "closedAt") VALUES ('e3', 'svc.a', NULL, now())`);
});

test("a muted monitor doesn't open an outage, and one already open still recovers", { skip }, async () => {
  const muted = { mutedUntil: at(100).toISOString() };
  for (let i = 0; i < 5; i++) await monitors.recordObservation({ ...obs("down"), config: muted }, at(i));
  assert.equal((await episodes()).length, 0);
  for (let i = 5; i < 8; i++) await monitors.recordObservation(obs("down"), at(i));
  assert.equal((await episodes()).length, 1);
  await monitors.recordObservation({ ...obs("ok"), config: muted }, at(8));
  await monitors.recordObservation({ ...obs("ok"), config: muted }, at(9));
  assert.equal((await episodes())[0].openSlug, null);
});
