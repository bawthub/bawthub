import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";
import type { AppEnv } from "../lib/env";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let app: Hono<AppEnv>;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("pushbell");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../lib/prisma"));
  const { internalPushNotificationRoutes } = await import("./internal-push-notifications");
  app = new Hono<AppEnv>();
  app.route("/", internalPushNotificationRoutes);
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

const push = (body: Record<string, unknown>) => app.request("/internal/notifications/push", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

test("a push is recorded once and a retry keeps its read state", { skip }, async () => {
  const body = { pushId: "abc123", botId: "nova", userId: "test-user", title: "Nova",
    message: "Build is green", urgency: "normal", link: "/tasks", result: "sent" };
  assert.equal((await push(body)).status, 200);
  const [row] = await prisma.botReplyNotification.findMany({ where: { turnId: "push-abc123" } });
  assert.equal(row.entityId, "test-user");
  assert.equal(row.body, "Build is green");
  assert.equal(row.severity, "INFO");
  await prisma.botReplyNotification.update({ where: { id: row.id }, data: { readAt: new Date() } });

  assert.equal((await push({ ...body, message: "changed" })).status, 200);
  const rows = await prisma.botReplyNotification.findMany({ where: { turnId: "push-abc123" } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].body, "Build is green");
  assert.ok(rows[0].readAt);
});

test("an undelivered push is refused without a row", { skip }, async () => {
  const response = await push({ pushId: "def456", botId: "nova", userId: "test-user", title: "Nova",
    message: "x", urgency: "normal", result: "ha_error:503" });
  assert.equal(response.status, 400);
  assert.equal(await prisma.botReplyNotification.count({ where: { turnId: "push-def456" } }), 0);
});

test("a new version of an approved Playground item adds no entry and puts its line back", { skip }, async () => {
  const { dismissLookAtArtifact, readActiveLookAt, replaceLookAt } = await import("../lib/lookAtStore");
  const artifactId = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
  await replaceLookAt("test-user", [{ text: "Approve this", link: `/media/playground?open=${artifactId}` }], "examplebot");
  await dismissLookAtArtifact("test-user", artifactId);
  assert.deepEqual((await readActiveLookAt("test-user")).items, []);
  const response = await app.request("/internal/notifications/playground", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ artifactId, botId: "nova", userId: "test-user", title: "Nova", message: "Sunset", revision: 2 }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await readActiveLookAt("test-user")).items.map((item) => item.text), ["Approve this"]);
  assert.equal(await prisma.botReplyNotification.count({ where: { turnId: `playground-${artifactId}` } }), 0);
});

test("removing Playground items removes only that user's entries for them", { skip }, async () => {
  const [gone, kept] = ["pg_01JABCDEFGHJKMNPQRSTVWXYZ1", "pg_01JABCDEFGHJKMNPQRSTVWXYZ2"];
  const post = (path: string, body: Record<string, unknown>) => app.request(`/internal/notifications/playground${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  for (const [userId, artifactId] of [["test-user", gone], ["test-user", kept], ["other-user", gone]]) {
    assert.equal((await post("", { artifactId, botId: "nova", userId, title: "Nova", message: "Sunset" })).status, 200);
  }
  const removal = { userId: "test-user", artifactIds: [gone] };
  assert.deepEqual(await (await post("/remove", removal)).json(), { ok: true, removed: 1 });
  assert.deepEqual(await (await post("/remove", removal)).json(), { ok: true, removed: 0 });
  const rows = await prisma.botReplyNotification.findMany({ where: { turnId: { in: [gone, kept].map((id) => `playground-${id}`) } } });
  assert.deepEqual(rows.map((row) => [row.entityId, row.turnId]).sort(),
    [["other-user", `playground-${gone}`], ["test-user", `playground-${kept}`]]);
  assert.equal((await post("/remove", { userId: "test-user", artifactIds: [] })).status, 400);
});
