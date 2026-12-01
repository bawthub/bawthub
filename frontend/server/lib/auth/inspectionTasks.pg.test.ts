import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";
import { loadInspectionTasks } from "./inspectionTasks";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t2523");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
});

after(async () => {
  await prisma?.$disconnect();
  await db?.close();
});

test("inspection reads only unarchived, non-deleted assigned tasks linked to this account and bot", { skip }, async () => {
  const principal = { userId: "fixture-owner", botId: "fixture-bot" };
  const otherUser = "fixture-other-user";
  const otherBot = "fixture-other-bot";
  for (const [number, assignee, sessionUser, sessionBot, state] of [
    [1, principal.botId, principal.userId, principal.botId, "active"],
    [2, principal.botId, otherUser, principal.botId, "active"],
    [3, principal.botId, principal.userId, otherBot, "active"],
    [4, otherBot, principal.userId, principal.botId, "active"],
    [5, principal.botId, null, null, "active"],
    [6, principal.botId, principal.userId, principal.botId, "archived"],
    [7, principal.botId, principal.userId, principal.botId, "deleted"],
  ] as const) {
    const id = `inspection-task-${number}`;
    const sessionId = `${id}-session`;
    await db!.raw.query(
      `INSERT INTO "AgentTask" ("id", "shortId", "title", "description", "status", "agentBotId", "archivedAt", "updatedAt")
       VALUES ($1, $2, 'Fixture card', 'Synthetic detail excluded by the projection',
         (CASE WHEN $4 = 'deleted' THEN 'DELETED' ELSE 'QUEUED' END)::"TaskStatus",
         $3, CASE WHEN $4 = 'archived' THEN now() ELSE NULL END, now())`,
      [id, `TASK-${252300 + number}`, assignee, state],
    );
    if (!sessionUser || !sessionBot) continue;
    await db!.raw.query(
      `INSERT INTO "AgentConversationIdentity" ("sessionId", "botId", "userId") VALUES ($1, $2, $3)`,
      [sessionId, sessionBot, sessionUser],
    );
    await db!.raw.query(
      `INSERT INTO "AgentTaskSession" ("id", "taskId", "sessionId", "botId", "userId", "source")
       VALUES ($1, $2, $1, $3, $4, 'AGENT')`,
      [sessionId, id, sessionBot, sessionUser],
    );
  }
  assert.deepEqual(await loadInspectionTasks(prisma, principal), [
    { shortId: "TASK-252301", title: "Fixture card", status: "QUEUED", priority: "MEDIUM" },
  ]);
  assert.deepEqual(await loadInspectionTasks(prisma, { ...principal, userId: otherUser }), [
    { shortId: "TASK-252302", title: "Fixture card", status: "QUEUED", priority: "MEDIUM" },
  ]);
});
