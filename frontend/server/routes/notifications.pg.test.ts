import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";
import { setRequestUser } from "../lib/identity/requestUser";
import type { AppEnv } from "../lib/env";
import { visibleApprovalFeedItems } from "../../src/app/notifications/visibleFeed";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let app: Hono<AppEnv>;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("approvalfeed");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../lib/prisma"));
  const { notificationRoutes } = await import("./notifications");
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setRequestUser(c, { id: "test-user", email: null, via: "session" });
    await next();
  });
  app.route("/", notificationRoutes);
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

test("opening the bell clears a pending approval outside page one, without deleting history", { skip }, async () => {
  await prisma.botReplyNotification.create({
    data: { entityId: "test-user", botId: "bot-a", turnId: "older", title: "Approval needed", severity: "WARNING",
      createdAt: new Date("2025-01-01"), metadata: { type: "approval", requestId: "request-old" } },
  });
  await prisma.botReplyNotification.createMany({
    data: Array.from({ length: 25 }, (_, index) => ({
      entityId: "test-user", botId: "bot-a", turnId: `newer-${index}`, title: "Past update",
      readAt: new Date(), createdAt: new Date("2025-02-01"),
    })),
  });
  const feed = async (limit = 25) => {
    const response = await app.request(`/api/notifications?limit=${limit}`);
    assert.equal(response.status, 200);
    return response.json() as Promise<{ unreadCount: number; items: Array<{ turnId: string; metadata: { type?: string; requestId?: string } | null }> }>;
  };
  const initial = await feed();
  assert.equal(initial.unreadCount, 1);
  assert.equal(initial.items.some((item) => item.turnId === "older"), false);

  const marked = await app.request("/api/notifications/mark-read", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ approval_request_ids: ["request-old"] }),
  });
  assert.equal(marked.status, 200, await marked.clone().text());
  assert.equal(((await marked.json()) as { updated: number }).updated, 1);
  assert.equal((await feed()).unreadCount, 0);

  // Resolving the approval removes its ID from the pinned store. The server
  // retains the notification and the client then displays it as read history.
  const history = (await feed(100)).items;
  assert.equal(visibleApprovalFeedItems(history, new Set(["request-old"])).some((item) => item.turnId === "older"), false);
  assert.equal(visibleApprovalFeedItems(history, new Set()).some((item) => item.turnId === "older"), true);
});

test("approval IDs only mark unread approval rows for the current user", { skip }, async () => {
  await prisma.botReplyNotification.createMany({ data: [
    { entityId: "test-user", botId: "bot-b", turnId: "approval", title: "Approve", metadata: { type: "approval", requestId: "shared" } },
    { entityId: "test-user", botId: "bot-b", turnId: "task", title: "Task", metadata: { type: "agent_task", requestId: "shared" } },
    { entityId: "other-user", botId: "bot-b", turnId: "other-approval", title: "Approve", metadata: { type: "approval", requestId: "shared" } },
  ] });
  const response = await app.request("/api/notifications/mark-read", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ approval_request_ids: ["shared"] }),
  });
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { updated: number }).updated, 1);
  assert.equal(await prisma.botReplyNotification.count({ where: { entityId: "test-user", readAt: null, turnId: "task" } }), 1);
  assert.equal(await prisma.botReplyNotification.count({ where: { entityId: "other-user", readAt: null } }), 1);
  assert.equal((await app.request("/api/notifications/mark-read", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ approval_request_ids: ["shared"], all: true }),
  })).status, 400);
});
