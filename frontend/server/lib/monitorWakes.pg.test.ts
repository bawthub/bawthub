// TASK-1712 slice 3: wake sweeps against the real migrations, with a stubbed
// llm-bawt. Uses pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY
// cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";
import type { TaskDispatchDeliveryRequest, TaskDispatchSubmission } from "./taskDispatchDelivery";

let db: PgTestDatabase | undefined;
let wakes: typeof import("./monitorWakes");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1712wk");
  process.env.DATABASE_URL = db.url;
  wakes = await import("./monitorWakes");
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
  await db!.raw.query(`INSERT INTO "MonitorEpisode" (id, slug, "openSlug", "openedAt", "lastError") VALUES ('ep1', 'svc.a', 'svc.a', now() - interval '1 minute', 'HTTP 503')`);
});

const checks = [{ slug: "svc.a", name: "Svc A", config: { wake: { bot: "helper", user: "user-1" } } }];

function stub(...outcomes: TaskDispatchSubmission["kind"][]) {
  const sent: TaskDispatchDeliveryRequest[] = [];
  return {
    sent,
    submit: async (req: TaskDispatchDeliveryRequest): Promise<TaskDispatchSubmission> => {
      sent.push(req);
      const kind = outcomes.shift() ?? "queued";
      if (kind === "queued") return { kind, receipt: { deliveryId: `d${sent.length}`, triggerMessageId: req.triggerMessageId, botId: req.botId, userId: req.userId, status: "queued" } };
      if (kind === "not_durable") return { kind };
      return { kind, reason: `${kind} by stub` };
    },
  };
}

async function episode() {
  return (await db!.raw.query(`SELECT "notifyCount", "wakeDeliveryId", "wakeError", "recoveryNotifiedAt" FROM "MonitorEpisode" WHERE id = 'ep1'`)).rows[0];
}

test("an open episode wakes its bot once, in its own thread, as the configured user", { skip }, async () => {
  const s = stub();
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  assert.equal(s.sent.length, 1);
  assert.deepEqual([s.sent[0].botId, s.sent[0].userId], ["helper", "user-1"]);
  assert.equal(s.sent[0].triggerMessageId, wakes.wakeTriggerId("monitor:svc.a:ep1:open"));
  const row = await episode();
  assert.deepEqual([row.notifyCount, row.wakeDeliveryId, row.wakeError], [1, "d1", null]);
});

test("an undelivered wake is recorded and retried later with the same id", { skip }, async () => {
  const s = stub("uncertain", "queued");
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  assert.match((await episode()).wakeError, /^open: uncertain by stub/);
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  assert.equal(s.sent.length, 1, "backs off");
  await wakes.sendMonitorWakes(checks, { submit: s.submit, now: () => new Date(Date.now() + wakes.WAKE_RETRY_MS + 1000) });
  assert.equal(s.sent.length, 2);
  assert.equal(s.sent[1].triggerMessageId, s.sent[0].triggerMessageId);
  assert.equal((await episode()).notifyCount, 1);
});

test("recovery sends one close notice to a bot that was told", { skip }, async () => {
  const s = stub();
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  await db!.raw.query(`UPDATE "MonitorEpisode" SET "openSlug" = NULL, "closedAt" = now() WHERE id = 'ep1'`);
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  assert.equal(s.sent.length, 2);
  assert.match(s.sent[1].message, /^\[Monitor recovered\]/);
  assert.ok((await episode()).recoveryNotifiedAt);
});

test("a retry resends the exact first request even after the error text changes", { skip }, async () => {
  const s = stub("uncertain", "queued");
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  await db!.raw.query(`UPDATE "MonitorEpisode" SET "lastError" = 'no ping for 9000s' WHERE id = 'ep1'`);
  const changed = [{ ...checks[0], config: { wake: { bot: "other", user: "user-2" } } }];
  await wakes.sendMonitorWakes(changed, { submit: s.submit, now: () => new Date(Date.now() + wakes.WAKE_RETRY_MS + 1000) });
  assert.equal(s.sent.length, 2);
  assert.deepEqual(s.sent[1], s.sent[0]);
  const row = (await db!.raw.query(`SELECT "notifyCount", "wakePending" FROM "MonitorEpisode" WHERE id = 'ep1'`)).rows[0];
  assert.deepEqual([row.notifyCount, row.wakePending], [1, null]);
});

test("an uncertain open is reconciled after the outage closes, then the close is sent", { skip }, async () => {
  const s = stub("uncertain", "queued", "queued");
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  await db!.raw.query(`UPDATE "MonitorEpisode" SET "openSlug" = NULL, "closedAt" = now() WHERE id = 'ep1'`);
  const later = () => new Date(Date.now() + wakes.WAKE_RETRY_MS + 1000);
  await wakes.sendMonitorWakes(checks, { submit: s.submit, now: later });
  await wakes.sendMonitorWakes(checks, { submit: s.submit, now: later });
  await wakes.sendMonitorWakes(checks, { submit: s.submit, now: later });
  assert.equal(s.sent.length, 3);
  assert.equal(s.sent[1].triggerMessageId, s.sent[0].triggerMessageId);
  assert.match(s.sent[2].message, /^\[Monitor recovered\]/);
  const row = await episode();
  assert.equal(row.notifyCount, 1);
  assert.ok(row.recoveryNotifiedAt);
});

test("a capability wake picks a holder and later wakes follow that bot", { skip }, async () => {
  const s = stub();
  const byCap = [{ slug: "svc.a", name: "Svc A", config: { wake: { capability: "coordinate", user: "user-1" } } }];
  const holders = [{ slug: "busy", state: { turn: { kind: "executing" } } }, { slug: "free", state: { turn: { kind: "idle" } } }];
  await wakes.sendMonitorWakes(byCap, { submit: s.submit, holders: async () => holders });
  await db!.raw.query(`UPDATE "MonitorEpisode" SET "openSlug" = NULL, "closedAt" = now() WHERE id = 'ep1'`);
  await wakes.sendMonitorWakes(byCap, { submit: s.submit, holders: async () => [{ slug: "other", state: { turn: { kind: "idle" } } }] });
  assert.deepEqual(s.sent.map((r) => r.botId), ["free", "free"]);
});

test("no capability holder records why and retries after the backoff", { skip }, async () => {
  const s = stub();
  const byCap = [{ slug: "svc.a", name: "Svc A", config: { wake: { capability: "coordinate", user: "user-1" } } }];
  await wakes.sendMonitorWakes(byCap, { submit: s.submit, holders: async () => [] });
  assert.match((await episode()).wakeError, /^open: no available bot holds coordinate/);
  const later = () => new Date(Date.now() + wakes.WAKE_RETRY_MS + 1000);
  await wakes.sendMonitorWakes(byCap, { submit: s.submit, holders: async () => [{ slug: "free" }], now: later });
  assert.deepEqual(s.sent.map((r) => r.botId), ["free"]);
});

test("a muted check sends no alert, but its recovery still goes to a bot that was told", { skip }, async () => {
  const s = stub();
  const muted = [{ ...checks[0], config: { ...checks[0].config, mutedUntil: new Date(Date.now() + 3600_000).toISOString() } }];
  await wakes.sendMonitorWakes(muted, { submit: s.submit });
  assert.equal(s.sent.length, 0);
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  await db!.raw.query(`UPDATE "MonitorEpisode" SET "openSlug" = NULL, "closedAt" = now() WHERE id = 'ep1'`);
  await wakes.sendMonitorWakes(muted, { submit: s.submit });
  assert.equal(s.sent.length, 2);
  assert.match(s.sent[1].message, /^\[Monitor recovered\]/);
});

test("a rejected alert retried during a mute waits, then resends unchanged", { skip }, async () => {
  const s = stub("rejected", "queued");
  await wakes.sendMonitorWakes(checks, { submit: s.submit });
  const muted = [{ ...checks[0], config: { ...checks[0].config, mutedUntil: new Date(Date.now() + 3600_000).toISOString() } }];
  const later = () => new Date(Date.now() + wakes.WAKE_RETRY_MS + 1000);
  await wakes.sendMonitorWakes(muted, { submit: s.submit, now: later });
  assert.equal(s.sent.length, 1);
  assert.equal((await episode()).notifyCount, 0);
  await wakes.sendMonitorWakes(checks, { submit: s.submit, now: later });
  assert.equal(s.sent.length, 2);
  assert.deepEqual(s.sent[1], s.sent[0]);
  assert.equal((await episode()).notifyCount, 1);
});

test("checks without wake config send nothing", { skip }, async () => {
  const s = stub();
  await wakes.sendMonitorWakes([{ slug: "svc.a", name: "Svc A", config: {} }], { submit: s.submit });
  assert.equal(s.sent.length, 0);
});
