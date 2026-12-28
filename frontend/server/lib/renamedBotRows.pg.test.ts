// TASK-4564: a renamed bot's rows against the real migrations. Uses
// pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let moveRenamedBotRows: typeof import("./renamedBotRows").moveRenamedBotRows;
const announced: string[] = [];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4564");
  process.env.DATABASE_URL = db.url;
  // The post-commit publish must not reach a live llm-bawt.
  mock.module("./taskWrites/publish", { namedExports: {
    publishTaskChanged: async () => {}, publishProjectChanged: async (ids: Set<string>) => { announced.push(...ids); },
  } });
  ({ moveRenamedBotRows } = await import("./renamedBotRows"));
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db?.close();
});

const q = async (sql: string) => (await db!.raw.query(sql)).rows;

async function seed(bot: string) {
  await q(`INSERT INTO "AgentProject" (id, name, "agentBotId", "updatedAt") VALUES ('p-${bot}', 'P ${bot}', '${bot}', '2020-01-01')`);
  await q(`INSERT INTO "AgentTask" (id, "shortId", title, "agentBotId", "projectId", "updatedAt") VALUES ('t-${bot}', 'TASK-${bot}', 'card', '${bot}', 'p-${bot}', '2020-01-01')`);
  await q(`INSERT INTO "AgentActivity" (id, "taskId", type, "actorType", "actorId", meta) VALUES
    ('a-${bot}', 't-${bot}', 'COMMENT', 'bot', '${bot}', '{"botId": "${bot}", "note": "${bot}"}'),
    ('h-${bot}', 't-${bot}', 'COMMENT', 'user', '${bot}', NULL)`);
  await q(`INSERT INTO "AgentTaskReview" (id, "taskId", "actorType", "actorId", stage, verdict, body, "idempotencyKey")
    VALUES ('r-${bot}', 't-${bot}', 'bot', '${bot}', 'IMPLEMENTATION', 'APPROVE', 'ok', 'k')`);
  await q(`INSERT INTO "TrackedRepo" (id, name, path) VALUES ('repo-${bot}', 'repo', '/r/${bot}')`);
  await q(`INSERT INTO "ManagedWorkspace" (id, "repoId", "ownerBotId") VALUES ('w-${bot}', 'repo-${bot}', '${bot}')`);
  await q(`INSERT INTO "MonitorEpisode" (id, slug, "wakeBotId", "wakePending") VALUES ('e-${bot}', 'svc.${bot}', '${bot}', '{"botId": "${bot}", "text": "x"}')`);
}

test("everything of the bot's moves, other bots and people keep theirs, and a repeat changes nothing", { skip }, async () => {
  await seed("old-one");
  await seed("other");
  // Left over from an earlier bot under the new ID.
  await q(`INSERT INTO "ManagedWorkspace" (id, "repoId", "ownerBotId") VALUES ('w-stale', 'repo-old-one', 'new-one')`);
  await q(`INSERT INTO "UserPreference" ("entityId", key, value, "updatedAt") VALUES
    ('u1', 'bawthub-selected-bot', '"old-one"', now()),
    ('u1', 'chat-timeline-range-v1:old-one', '{"kind":"recent","days":30}', now()),
    ('u1', 'chat-timeline-range-v1:new-one', '{"kind":"recent","days":1}', now()),
    ('u2', 'bawthub-bot-order', '["other","old-one"]', now())`);
  const { prisma } = await import("./prisma");
  const moved = await moveRenamedBotRows(prisma, "old-one", "new-one");
  assert.equal(moved["AgentTask.agentBotId"], 1);
  assert.equal(moved["AgentActivity.actorId"], 1);
  assert.deepEqual(announced, ["p-old-one"]);

  assert.deepEqual(await q(`SELECT "agentBotId" AS bot, "updatedAt"::date::text AS day FROM "AgentProject" ORDER BY id`),
    [{ bot: "new-one", day: "2020-01-01" }, { bot: "other", day: "2020-01-01" }]);
  assert.deepEqual(await q(`SELECT "agentBotId" AS bot, "updatedAt"::date::text AS day FROM "AgentTask" ORDER BY id`),
    [{ bot: "new-one", day: "2020-01-01" }, { bot: "other", day: "2020-01-01" }]);
  assert.deepEqual(await q(`SELECT id, "actorId" AS actor, meta FROM "AgentActivity" ORDER BY id`), [
    { id: "a-old-one", actor: "new-one", meta: { botId: "new-one", note: "old-one" } },
    { id: "a-other", actor: "other", meta: { botId: "other", note: "other" } },
    { id: "h-old-one", actor: "old-one", meta: null },
    { id: "h-other", actor: "other", meta: null },
  ]);
  assert.deepEqual(await q(`SELECT "actorId" AS actor FROM "AgentTaskReview" ORDER BY id`), [{ actor: "new-one" }, { actor: "other" }]);
  assert.deepEqual(await q(`SELECT id, "ownerBotId" AS bot FROM "ManagedWorkspace" ORDER BY id`),
    [{ id: "w-old-one", bot: "new-one" }, { id: "w-other", bot: "other" }]);
  assert.deepEqual(await q(`SELECT "wakeBotId" AS bot, "wakePending" AS pending FROM "MonitorEpisode" ORDER BY id`),
    [{ bot: "new-one", pending: { botId: "new-one", text: "x" } }, { bot: "other", pending: { botId: "other", text: "x" } }]);
  assert.deepEqual(await q(`SELECT "entityId" AS who, key, value FROM "UserPreference" ORDER BY 1, 2`), [
    { who: "u1", key: "bawthub-selected-bot", value: '"new-one"' },
    { who: "u1", key: "chat-timeline-range-v1:new-one", value: '{"kind":"recent","days":30}' },
    { who: "u2", key: "bawthub-bot-order", value: '["other","new-one"]' },
  ]);
  assert.deepEqual(await moveRenamedBotRows(prisma, "old-one", "new-one"), {});
});

test("a failure part way moves nothing", { skip }, async () => {
  const { prisma } = await import("./prisma");
  await q(`ALTER TABLE "UserPreference" ADD CONSTRAINT no_third CHECK (value NOT LIKE '%third%')`);
  await assert.rejects(moveRenamedBotRows(prisma, "new-one", "third"));
  assert.deepEqual(await q(`SELECT count(*)::int AS n FROM "AgentTask" WHERE "agentBotId" = 'third'`), [{ n: 0 }]);
});
