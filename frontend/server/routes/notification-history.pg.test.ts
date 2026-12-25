import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";
import type { AppEnv } from "../lib/env";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let app: Hono<AppEnv>;
const TOKEN = "t".repeat(40);

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("alertbell");
  process.env.DATABASE_URL = db.url;
  const dir = mkdtempSync(path.join(tmpdir(), "alerthook-"));
  writeFileSync(path.join(dir, "hook"), TOKEN);
  process.env.BAWTHUB_ALERT_HOOK_TOKEN_FILE = path.join(dir, "hook");
  ({ prisma } = await import("../lib/prisma"));
  const { grafanaAlertHookRoutes, internalNotificationHistoryRoutes } = await import("./notification-history");
  app = new Hono<AppEnv>();
  app.route("/", grafanaAlertHookRoutes);
  app.route("/", internalNotificationHistoryRoutes);
});

after(async () => {
  if (skip) return;
  delete process.env.BAWTHUB_ALERT_HOOK_TOKEN_FILE;
  await prisma?.$disconnect();
  await db?.close();
});

const alert = (status: string) => ({
  status, fingerprint: "fp1", startsAt: "2026-11-06T01:00:00Z", endsAt: status === "resolved" ? "2026-11-06T01:05:00Z" : "0001-01-01T00:00:00Z",
  labels: { alertname: "Swap" }, annotations: { summary: "swap high" }, dashboardURL: "http://grafana.example/d/echo-host",
});

const hook = (body: unknown, token = TOKEN, user = "test-user") => app.request(`/api/hooks/grafana/alerts?user=${user}`, {
  method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body),
});

test("the hook refuses a wrong token and writes nothing", { skip }, async () => {
  assert.equal((await hook({ alerts: [alert("firing")] }, "w".repeat(40))).status, 401);
  assert.equal(await prisma.botReplyNotification.count({ where: { kind: "alert" } }), 0);
});

test("one entry per alert: the resolve changes it in place and keeps read state", { skip }, async () => {
  assert.equal((await hook({ alerts: [alert("firing")] })).status, 200);
  const [first] = await prisma.botReplyNotification.findMany({ where: { kind: "alert" } });
  assert.equal(first.botId, "grafana");
  assert.equal(first.severity, "WARNING");
  const readAt = new Date();
  await prisma.botReplyNotification.update({ where: { id: first.id }, data: { readAt } });

  assert.equal((await hook({ alerts: [alert("firing")] })).status, 200); // 4h repeat
  const resolved = { ...alert("resolved"), annotations: { summary: "swap fine" } };
  assert.equal((await hook({ alerts: [resolved] })).status, 200);
  assert.equal((await hook({ alerts: [alert("firing")] })).status, 200); // late firing
  const rows = await prisma.botReplyNotification.findMany({ where: { kind: "alert" } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, first.id);
  assert.equal(rows[0].title, "Swap resolved");
  assert.equal(rows[0].body, "swap high");
  assert.equal(rows[0].severity, "INFO");
  assert.equal((rows[0].metadata as { endsAt: string }).endsAt, "2026-11-06T01:05:00Z");
  assert.deepEqual(rows[0].readAt, readAt);
  assert.deepEqual(rows[0].createdAt, first.createdAt);
});

test("a resolve without a firing is one entry; a new startsAt is a new unread one", { skip }, async () => {
  const user = "other-user";
  const rows = () => prisma.botReplyNotification.findMany({ where: { entityId: user }, orderBy: { createdAt: "asc" } });
  await hook({ alerts: [alert("resolved")] }, TOKEN, user);
  await hook({ alerts: [alert("firing")] }, TOKEN, user);
  assert.deepEqual((await rows()).map((r) => r.title), ["Swap resolved"]);
  await hook({ alerts: [{ ...alert("firing"), startsAt: "2026-11-06T02:00:00Z" }] }, TOKEN, user);
  const after = await rows();
  assert.deepEqual(after.map((r) => r.title), ["Swap resolved", "Swap firing"]);
  assert.equal(after[1].readAt, null);
});

test("history filters by kind, returns compact rows and never marks read", { skip }, async () => {
  await prisma.botReplyNotification.create({
    data: { entityId: "test-user", botId: "nova", turnId: "turn-x", title: "nova replied", body: "hi" },
  });
  const res = await app.request("/internal/notifications?user=test-user&kind=alert&limit=5");
  assert.equal(res.status, 200);
  const { items } = await res.json() as { items: Array<Record<string, unknown>> };
  assert.equal(items.length, 1);
  assert.ok(items.every((i) => i.kind === "alert"));
  assert.equal(items[0].status, "resolved");
  assert.equal(items[0].link, "http://grafana.example/d/echo-host");
  const all = await (await app.request("/internal/notifications?user=test-user")).json() as { items: unknown[] };
  assert.equal(all.items.length, 2);
  assert.equal(await prisma.botReplyNotification.count({ where: { entityId: "test-user", readAt: null, kind: "bot_reply" } }), 1);
  assert.equal((await app.request("/internal/notifications?user=test-user&kind=bogus")).status, 400);
});

test("one push is looked up by its id, for its own user only", { skip }, async () => {
  await prisma.botReplyNotification.create({
    data: { entityId: "test-user", botId: "nova", turnId: "push-reminder-1", kind: "push", title: "nova", body: "hi", readAt: new Date() },
  });
  const items = async (user: string) => (await (await app.request(`/internal/notifications?user=${user}&push_id=reminder-1`)).json() as
    { items: Array<{ read: boolean }> }).items;
  assert.deepEqual((await items("test-user")).map((item) => item.read), [true]);
  assert.deepEqual(await items("other-user"), []);
});

test("excluded bots' entries are left out before the limit applies", { skip }, async () => {
  const entityId = "exclude-user";
  for (const [i, botId] of ["nova", "hidden-a", "hidden-b"].entries()) {
    await prisma.botReplyNotification.create({
      data: { entityId, botId, turnId: `turn-${botId}`, title: botId, body: "hi", createdAt: new Date(Date.UTC(2026, 0, 1, i)) },
    });
  }
  const bots = async (query: string) => (await (await app.request(`/internal/notifications?user=${entityId}&${query}`)).json() as
    { items: Array<{ bot: string }> }).items.map((item) => item.bot);
  assert.deepEqual(await bots("limit=1&exclude_bot=hidden-a&exclude_bot=hidden-b"), ["nova"]);
  assert.deepEqual(await bots("limit=5"), ["hidden-b", "hidden-a", "nova"]);
});
