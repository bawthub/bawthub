// TASK-3403: a deleted bot's rows against the real migrations. Uses
// pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let removeDeletedBotRows: typeof import("./deletedBotRows").removeDeletedBotRows;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t3403");
  process.env.DATABASE_URL = db.url;
  // The post-commit publish must not reach a live llm-bawt.
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {}, publishProjectChanged: async () => {} } });
  ({ removeDeletedBotRows } = await import("./deletedBotRows"));
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db?.close();
});

/** The same fixture for `bot`, with ids suffixed so two bots coexist. */
async function seed(bot: string) {
  const q = (sql: string) => db!.raw.query(sql);
  await q(`INSERT INTO "AgentProject" (id, name, "agentBotId", "updatedAt") VALUES ('p-${bot}', 'P ${bot}', '${bot}', now())`);
  await q(`INSERT INTO "AgentTask" (id, "shortId", title, "agentBotId", "projectId", "updatedAt") VALUES ('t-${bot}', 'TASK-${bot}', 'card', '${bot}', 'p-${bot}', now())`);
  await q(`INSERT INTO "AgentActivity" (id, "taskId", type, "actorType", "actorId") VALUES ('a-${bot}', 't-${bot}', 'COMMENT', 'bot', '${bot}')`);
  await q(`INSERT INTO "AgentConversationIdentity" ("sessionId", "botId", "userId") VALUES ('s-${bot}', '${bot}', 'u1')`);
  await q(`INSERT INTO "AgentTaskSession" (id, "taskId", "sessionId", "botId", "userId", source) VALUES ('ts-${bot}', 't-${bot}', 's-${bot}', '${bot}', 'u1', 'AGENT')`);
  await q(`INSERT INTO "AgentTaskTurn" (id, "taskSessionId", "triggerMessageId", source) VALUES ('tt-${bot}', 'ts-${bot}', 'm1', 'AGENT')`);
  await q(`INSERT INTO "BotReplyNotification" (id, "entityId", "botId", "turnId", title) VALUES ('n-${bot}', 'u1', '${bot}', 'turn-${bot}', 'hi')`);
  await q(`INSERT INTO "TrackedRepo" (id, name, path) VALUES ('r-${bot}', 'repo', '/r/${bot}')`);
  await q(`INSERT INTO "ManagedWorkspace" (id, "repoId", "ownerBotId") VALUES ('w-${bot}', 'r-${bot}', '${bot}')`);
  await q(`INSERT INTO "AvatarSettings" (id, "modelPath", "meshVisibility", "morphOverrides", "linkedBotSlug", "updatedAt") VALUES ('av-${bot}', '/m/${bot}.vrm', '{}', '{}', '${bot}', now())`);
  await q(`INSERT INTO "MonitorEpisode" (id, slug, "wakeBotId", "wakePending") VALUES ('e-${bot}', 'svc.${bot}', '${bot}', '{"botId": "${bot}"}')`);
}

const one = async (sql: string) => (await db!.raw.query(sql)).rows[0];

test("removes or detaches the deleted bot's rows and keeps card history", { skip }, async () => {
  await seed("gone");
  await seed("stays");
  const before: Date = (await one(`SELECT clock_timestamp() AS t`)).t;
  // The slug recreated after the delete began: its new rows stay.
  await new Promise((r) => setTimeout(r, 20));
  await db!.raw.query(`INSERT INTO "BotReplyNotification" (id, "entityId", "botId", "turnId", title) VALUES ('n-new', 'u1', 'gone', 'turn-new', 'hi')`);
  await db!.raw.query(`INSERT INTO "AgentConversationIdentity" ("sessionId", "botId", "userId") VALUES ('s-new', 'gone', 'u1')`);
  await db!.raw.query(`INSERT INTO "AgentTaskSession" (id, "taskId", "sessionId", "botId", "userId", source) VALUES ('ts-new', 't-stays', 's-new', 'gone', 'u1', 'AGENT')`);
  const removed = await removeDeletedBotRows((await import("./prisma")).prisma, "gone", before);
  assert.deepEqual(removed, {
    "BotReplyNotification.botId": 1,
    "AgentTaskSession.botId": 1,
    "AgentConversationIdentity.botId": 1,
    "ManagedWorkspace.ownerBotId": 1,
    "AvatarSettings.linkedBotSlug": 1,
    "MonitorEpisode.wakeBotId": 1,
    "AgentProject.agentBotId": 1,
    "AgentTask.agentBotId": 1,
  });
  const gone = await one(`SELECT
    (SELECT count(*) FROM "BotReplyNotification" WHERE "botId"='gone')::int AS notif,
    (SELECT count(*) FROM "AgentTaskSession" WHERE "botId"='gone')::int AS sess,
    (SELECT count(*) FROM "AgentTaskTurn" WHERE id='tt-gone')::int AS turn,
    (SELECT count(*) FROM "AgentConversationIdentity" WHERE "botId"='gone')::int AS ident,
    (SELECT count(*) FROM "ManagedWorkspace" WHERE "ownerBotId"='gone')::int AS ws,
    (SELECT "linkedBotSlug" FROM "AvatarSettings" WHERE id='av-gone') AS avatar,
    (SELECT "wakeBotId" FROM "MonitorEpisode" WHERE id='e-gone') AS wake,
    (SELECT "wakePending" FROM "MonitorEpisode" WHERE id='e-gone') AS pending,
    (SELECT "agentBotId" FROM "AgentProject" WHERE id='p-gone') AS project,
    (SELECT "agentBotId" FROM "AgentTask" WHERE id='t-gone') AS task,
    (SELECT "actorId" FROM "AgentActivity" WHERE id='a-gone') AS actor`);
  assert.deepEqual(gone, { notif: 1, sess: 1, turn: 0, ident: 1, ws: 0, avatar: null, wake: null,
    pending: null, project: null, task: null, actor: "gone" });
  const stays = await one(`SELECT
    (SELECT count(*) FROM "BotReplyNotification" WHERE "botId"='stays')::int AS notif,
    (SELECT count(*) FROM "AgentTaskSession" WHERE "botId"='stays')::int AS sess,
    (SELECT "wakeBotId" FROM "MonitorEpisode" WHERE id='e-stays') AS wake,
    (SELECT "linkedBotSlug" FROM "AvatarSettings" WHERE id='av-stays') AS avatar`);
  assert.deepEqual(stays, { notif: 1, sess: 1, wake: "stays", avatar: "stays" });
  // A second report finds nothing left.
  const left = await one(`SELECT
    (SELECT string_agg(id, ',') FROM "BotReplyNotification" WHERE "botId"='gone') AS notif,
    (SELECT string_agg(id, ',') FROM "AgentTaskSession" WHERE "botId"='gone') AS sess,
    (SELECT string_agg("sessionId", ',') FROM "AgentConversationIdentity" WHERE "botId"='gone') AS ident`);
  assert.deepEqual(left, { notif: "n-new", sess: "ts-new", ident: "s-new" }, "only the recreated bot's rows are left");
  // A retry finds nothing more to remove.
  assert.deepEqual(await removeDeletedBotRows((await import("./prisma")).prisma, "gone", before), {});
});

test("a new wake to a recreated bot under the same slug, racing the cleanup, is kept", { skip }, async () => {
  const q = (sql: string) => db!.raw.query(sql);
  await q(`INSERT INTO "MonitorEpisode" (id, slug, "wakeBotId", "wakePending") VALUES ('e-race', 'svc.race', 'racer', '{"botId": "racer"}')`);
  const before: Date = (await one(`SELECT clock_timestamp() AS t`)).t;
  await new Promise((r) => setTimeout(r, 20));
  // The recreated bot gets a new wake on the same episode; its write holds the
  // row lock while the cleanup starts, then commits.
  await q("BEGIN");
  await q(`UPDATE "MonitorEpisode" SET "wakeBotId"='racer', "wakePending"='{"botId": "racer", "n": 2}', "updatedAt"=clock_timestamp() WHERE id='e-race'`);
  const cleanup = removeDeletedBotRows((await import("./prisma")).prisma, "racer", before);
  await new Promise((r) => setTimeout(r, 200));
  await q("COMMIT");
  assert.deepEqual(await cleanup, {});
  const row = await one(`SELECT "wakeBotId" AS wake, "wakePending" AS pending FROM "MonitorEpisode" WHERE id='e-race'`);
  assert.deepEqual(row, { wake: "racer", pending: { botId: "racer", n: 2 } });
});

test("open cards are unassigned (worked ones requeued), closed cards keep the name; openCardsOnly touches nothing else", { skip }, async () => {
  const q = (sql: string) => db!.raw.query(sql);
  const card = (id: string, status: string, extra = "") => q(`INSERT INTO "AgentTask" (id, "shortId", title, "agentBotId", status, "updatedAt"${extra ? ', "waitingOn", "waitingReason", "waitingSince"' : ""})
    VALUES ('${id}', 'TASK-${id}', 'card', 'ghost', '${status}', now()${extra})`);
  await card("c-run", "IN_PROGRESS");
  await card("c-wait", "WAITING", ", 'RESTART', 'restart', now()");
  await card("c-rev", "REVIEW");
  await card("c-done", "COMPLETED");
  await q(`INSERT INTO "AgentTask" (id, "shortId", title, "agentBotId", "coordinatorBotId", status, "updatedAt") VALUES ('k-open', 'TASK-k1', 'card', 'worker', 'ghost', 'REVIEW', now()), ('k-done', 'TASK-k2', 'card', 'worker', 'ghost', 'COMPLETED', now())`);
  await q(`INSERT INTO "BotReplyNotification" (id, "entityId", "botId", "turnId", title) VALUES ('n-ghost', 'u1', 'ghost', 'turn-ghost', 'hi')`);
  await new Promise((r) => setTimeout(r, 20));
  const before: Date = (await one(`SELECT clock_timestamp() AS t`)).t;
  const removed = await removeDeletedBotRows((await import("./prisma")).prisma, "ghost", before, { openCardsOnly: true });
  assert.deepEqual(removed, { "AgentTask.coordinatorBotId": 1, "AgentTask.agentBotId": 3 });
  const rows = (await q(`SELECT id, "agentBotId" AS bot, status, "waitingOn" AS w FROM "AgentTask" WHERE id LIKE 'c-%' ORDER BY id`)).rows;
  assert.deepEqual(rows, [
    { id: "c-done", bot: "ghost", status: "COMPLETED", w: null },
    { id: "c-rev", bot: null, status: "REVIEW", w: null },
    { id: "c-run", bot: null, status: "QUEUED", w: null },
    { id: "c-wait", bot: null, status: "QUEUED", w: null },
  ]);
  const kept = (await q(`SELECT id, "agentBotId" AS bot, "coordinatorBotId" AS coordinator, status FROM "AgentTask" WHERE id LIKE 'k-%' ORDER BY id`)).rows;
  assert.deepEqual(kept, [
    { id: "k-done", bot: "worker", coordinator: "ghost", status: "COMPLETED" },
    { id: "k-open", bot: "worker", coordinator: null, status: "REVIEW" },
  ]);
  const audits = await one(`SELECT count(*)::int AS n FROM "AgentActivity" WHERE "actorId"='bot-delete' AND "taskId" LIKE 'c-%'`);
  assert.equal(audits.n, 5, "3 unassigns + 2 requeues");
  const notif = await one(`SELECT count(*)::int AS n FROM "BotReplyNotification" WHERE "botId"='ghost'`);
  assert.equal(notif.n, 1, "a profile-only delete keeps the bot's data");
});
