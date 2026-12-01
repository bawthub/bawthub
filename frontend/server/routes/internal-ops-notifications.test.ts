import assert from "node:assert/strict";
import { before, beforeEach, mock, test } from "node:test";
import type { Hono } from "hono";
import type { AppEnv } from "../lib/env";

type Upsert = { where: { entityId_turnId: { entityId: string; turnId: string } }; create: Record<string, unknown>; update: unknown };
const upserts: Upsert[] = [];
let recipients: string[] | Error = [];

let app: Hono<AppEnv>;

before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: {
    botReplyNotification: { upsert: async (args: Upsert) => { upserts.push(args); return {}; } },
  } } });
  mock.module("../lib/notificationRecipients", { namedExports: {
    defaultNotificationRecipients: async () => {
      if (recipients instanceof Error) throw recipients;
      return recipients;
    },
  } });
  const { Hono } = await import("hono");
  const { internalPushNotificationRoutes } = await import("./internal-push-notifications");
  app = new Hono<AppEnv>();
  app.route("/", internalPushNotificationRoutes);
});

beforeEach(() => { upserts.length = 0; recipients = []; });

const post = (body: unknown) => app.request("/internal/notifications/ops", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

const entry = {
  jobId: "job-1", phase: "started", userId: "test-user", operation: "test.noop", title: "Started: No-op",
  body: "Job job-1.", state: "running", severity: "info",
};

test("TASK-1183: the caller user gets one ops entry that never overwrites", async () => {
  const res = await post(entry);
  assert.equal(res.status, 200);
  assert.equal(upserts.length, 1);
  assert.deepEqual(upserts[0].where, { entityId_turnId: { entityId: "test-user", turnId: "ops-job-job-1-started" } });
  assert.equal(upserts[0].create.botId, "ops");
  assert.deepEqual(upserts[0].update, {});
});

test("TASK-1183: no caller user goes to the shared default recipients", async () => {
  recipients = ["alice", "bob"];
  assert.equal((await post({ ...entry, userId: null })).status, 200);
  assert.deepEqual(upserts.map((u) => u.where.entityId_turnId.entityId), ["alice", "bob"]);
});

test("TASK-1183: unreadable recipients ask for a retry; nobody to tell is refused", async () => {
  recipients = new Error("down");
  assert.equal((await post({ ...entry, userId: null })).status, 503);
  recipients = [];
  assert.equal((await post({ ...entry, userId: null })).status, 422);
  assert.equal(upserts.length, 0);
});

test("TASK-1183: a malformed entry is a 400 without a row", async () => {
  assert.equal((await post({ ...entry, phase: "nope" })).status, 400);
  assert.equal(upserts.length, 0);
});
