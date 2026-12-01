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

test("firing, a repeat, and resolved make two alert entries; repeats keep read state", { skip }, async () => {
  assert.equal((await hook({ alerts: [alert("firing")] })).status, 200);
  const [first] = await prisma.botReplyNotification.findMany({ where: { kind: "alert" } });
  assert.equal(first.botId, "grafana");
  assert.equal(first.severity, "WARNING");
  await prisma.botReplyNotification.update({ where: { id: first.id }, data: { readAt: new Date() } });

  assert.equal((await hook({ alerts: [alert("firing")] })).status, 200); // 4h repeat
  assert.equal((await hook({ alerts: [alert("resolved")] })).status, 200);
  const rows = await prisma.botReplyNotification.findMany({ where: { kind: "alert" }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(rows.map((r) => r.title), ["Swap firing", "Swap resolved"]);
  assert.ok(rows[0].readAt);
});

test("history filters by kind, returns compact rows and never marks read", { skip }, async () => {
  await prisma.botReplyNotification.create({
    data: { entityId: "test-user", botId: "nova", turnId: "turn-x", title: "nova replied", body: "hi" },
  });
  const res = await app.request("/internal/notifications?user=test-user&kind=alert&limit=5");
  assert.equal(res.status, 200);
  const { items } = await res.json() as { items: Array<Record<string, unknown>> };
  assert.equal(items.length, 2);
  assert.ok(items.every((i) => i.kind === "alert"));
  assert.equal(items[0].status, "resolved");
  assert.equal(items[0].link, "http://grafana.example/d/echo-host");
  const all = await (await app.request("/internal/notifications?user=test-user")).json() as { items: unknown[] };
  assert.equal(all.items.length, 3);
  assert.equal(await prisma.botReplyNotification.count({ where: { entityId: "test-user", readAt: null, kind: "bot_reply" } }), 1);
  assert.equal((await app.request("/internal/notifications?user=test-user&kind=bogus")).status, 400);
});
