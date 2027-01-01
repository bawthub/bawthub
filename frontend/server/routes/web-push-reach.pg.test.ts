/** What llm-bawt asks before a bot promises an alert or a call (TASK-5070, TASK-4242). */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";
import type { AppEnv } from "../lib/env";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let app: Hono<AppEnv>;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("pushreach");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../lib/prisma"));
  ({ internalWebPushRoutes: app } = await import("./web-push"));
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

const reach = async (user: string) => (await app.request(`/internal/web-push/can-ring?user=${user}`)).json();
const device = (entityId: string, name: string, rings: boolean) => prisma.webPushSubscription.create({
  data: { entityId, endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, p256dh: "key", auth: "auth", rings },
});

test("it says whether the user has any device, and one that rings", { skip }, async () => {
  await device("user-b", "b1", true);
  assert.deepEqual(await reach("user-a"), { hasDevice: false, canRing: false });
  await device("user-a", "a1", false);
  assert.deepEqual(await reach("user-a"), { hasDevice: true, canRing: false });
  await device("user-a", "a2", true);
  assert.deepEqual(await reach("user-a"), { hasDevice: true, canRing: true });
});
