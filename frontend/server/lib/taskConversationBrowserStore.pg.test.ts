// Real PostgreSQL coverage belongs to the normal integrator throwaway-DB gate.
// Never point this test at a shared database.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";
import { TaskConversationContextError } from "./taskConversationContextLimits";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let store: typeof import("./taskConversationStore");
let sequence = 0;
before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t2364");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("./prisma"));
  store = await import("./taskConversationStore");
});
after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

async function fixture(ownedCount: number, foreignCount: number) {
  const id = `t2364-${++sequence}`;
  await db!.raw.query(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","updatedAt")
     VALUES ($1,$2,'Synthetic context','QUEUED',now())`,
    [id, `TASK-${236400 + sequence}`],
  );
  for (const [userId, count, primary] of [
    ["fixture-owner", ownedCount, false], ["fixture-other", foreignCount, true],
  ] as const) {
    const sessionId = `${id}-${userId}`;
    await db!.raw.query(
      `INSERT INTO "AgentConversationIdentity" ("sessionId","botId","userId")
       VALUES ($1,'fixture-bot',$2)`, [sessionId, userId],
    );
    await db!.raw.query(
      `INSERT INTO "AgentTaskSession"
       ("id","taskId","sessionId","botId","userId","source","isPrimary")
       VALUES ($1,$2,$1,'fixture-bot',$3,'AGENT',$4)`, [sessionId, id, userId, primary],
    );
    await db!.raw.query(
      `INSERT INTO "AgentTaskTurn" ("id","taskSessionId","triggerMessageId","source","linkedAt")
       SELECT $1 || '-' || n::text, $1, $1 || '-trigger-' || n::text, 'AGENT',
              '2026-01-01T00:00:00Z'::timestamptz
       FROM generate_series(1, $2::int) n`, [sessionId, count],
    );
  }
  return id;
}

test("browser source scope ignores 501 foreign turns and preserves empty owned navigation", { skip }, async () => {
  const task = await fixture(0, 501);
  const result = await store.listUserTaskAssociations(task, "fixture-owner");
  assert.deepEqual(result.sessions.map((session) => session.userId), ["fixture-owner"]);
  assert.deepEqual(result.sessions[0].turns, []);
  assert.equal(result.continuationSessionId, result.sessions[0].sessionId);
  assert.equal((await store.listTaskAssociations(task)).sessions[0].turns.length, 501);
});

test("500 owned turns retain grouping/order and internal all-user associations stay complete", { skip }, async () => {
  const task = await fixture(500, 501);
  const browser = await store.listUserTaskAssociations(task, "fixture-owner");
  const internal = await store.listTaskAssociations(task);
  assert.deepEqual(browser.sessions, internal.sessions.filter((session) => session.userId === "fixture-owner"));
  assert.equal(browser.sessions[0].turns.length, 500);
  assert.equal(internal.sessions.reduce((count, session) => count + session.turns.length, 0), 1001);
  const ids = browser.sessions[0].turns.map((turn) => turn.id);
  assert.deepEqual(ids, [...ids].sort(), "equal timestamps retain deterministic id ordering");
});

test("501 owned turns reject with the existing overflow contract", { skip }, async () => {
  const task = await fixture(501, 0);
  await assert.rejects(store.listUserTaskAssociations(task, "fixture-owner"),
    (error: unknown) => error instanceof TaskConversationContextError && error.code === "TOO_MANY_TURNS");
});
