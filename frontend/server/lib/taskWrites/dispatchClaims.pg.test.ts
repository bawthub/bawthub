// Real PostgreSQL dispatch-identity fencing. Requires the existing disposable
// TENANT_PG_TEST_URL harness; never points at a live tenant database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, mock, test } from "node:test";
import pg from "pg";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";

let db: PgTestDatabase | undefined;
let handler: typeof import("./handler");
let dispatch: typeof import("../taskDispatchService").dispatchTaskToLlmBawt;
let seq = 0;
const actor = { actorType: "user", actorId: "dispatch-fixture" } as const;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t2208");
  process.env.DATABASE_URL = db.url;
  mock.module("./publish", { namedExports: { publishTaskChanged: async () => {} } });
  handler = await import("./handler");
  ({ dispatchTaskToLlmBawt: dispatch } = await import("../taskDispatchService"));
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("../prisma");
  await prisma.$disconnect();
  await db?.close();
});

async function task() {
  const id = `dispatch-claim-${++seq}`;
  await db!.raw.query(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","updatedAt")
     VALUES ($1,$2,'Dispatch version fixture','QUEUED',now())`, [id, `TASK-${220800 + seq}`]);
  return id;
}

async function claim(id: string, botId = "bot-a") {
  return handler.TaskUpdateHandler.run(actor, async (ctx) => {
    assert.equal(await ctx.writeStatus(handler.claims.dispatchClaim(id, botId)), true);
    const { dispatchClaimId } = await ctx.tx.agentTask.findUniqueOrThrow({ where: { id }, select: { dispatchClaimId: true } });
    assert.ok(dispatchClaimId);
    await ctx.record({ type: "task.dispatched", taskId: id,
      meta: { botId, userId: "fixture-user", triggerMessageId: dispatchClaimId } });
    return dispatchClaimId;
  });
}

const finish = (id: string, claimId: string, status: "REVIEW" | "FAILED" = "REVIEW") =>
  handler.TaskUpdateHandler.run(actor, (ctx) =>
    ctx.writeStatus(handler.claims.dispatchFinish(id, "bot-a", status, "old response", claimId)));

test("unchanged claim accepts success and failure without clock comparisons", { skip }, async () => {
  for (const status of ["REVIEW", "FAILED"] as const) {
    const id = await task();
    const claimId = await claim(id);
    assert.equal(await finish(id, claimId, status), true);
    const { rows: [row] } = await db!.raw.query(`SELECT status, response FROM "AgentTask" WHERE id=$1`, [id]);
    assert.equal(row.status, status);
    assert.equal(row.response, "old response");
  }
});

test("same-owner re-dispatch and A -> B -> A reject the original claim", { skip }, async () => {
  for (const aba of [false, true]) {
    const id = await task();
    const original = await claim(id);
    if (aba) await claim(id, "bot-b");
    const newest = await claim(id);
    assert.notEqual(newest, original);
    assert.equal(await finish(id, original), false);
    assert.equal(await finish(id, newest), true);
  }
});

test("cancel then reopen and re-dispatch cannot revive the old completion", { skip }, async () => {
  const id = await task();
  const original = await claim(id);
  await handler.TaskUpdateHandler.run(actor, (ctx) =>
    ctx.writeStatus({ taskId: id, data: { status: "CANCELLED", response: "user cancelled" } }));
  await handler.TaskUpdateHandler.run(actor, (ctx) =>
    ctx.writeStatus({ taskId: id, data: { status: "QUEUED" } }));
  const newest = await claim(id);
  assert.equal(await finish(id, original, "FAILED"), false);
  assert.equal(await finish(id, newest), true);
});

test("an edit with an identical millisecond timestamp still invalidates the claim", { skip }, async () => {
  const id = await task();
  const claimId = await claim(id);
  // Use Prisma for both reads: node-postgres interprets timestamp-without-
  // timezone in the host TZ, whereas Prisma uses UTC.
  const { prisma } = await import("../prisma");
  const before = await prisma.agentTask.findUniqueOrThrow({ where: { id } });
  await handler.TaskUpdateHandler.run(actor, (ctx) =>
    ctx.writeStatus({
      taskId: id, data: { status: "IN_PROGRESS", updatedAt: before.updatedAt, response: "keep user's response" },
    }));
  assert.equal(await finish(id, claimId), false);
  const current = await prisma.agentTask.findUniqueOrThrow({ where: { id } });
  assert.equal(current.updatedAt.getTime(), before.updatedAt.getTime());
  assert.equal(current.response, "keep user's response");
  assert.equal(current.status, "IN_PROGRESS");
});

test("an earlier-started lifecycle writer invalidates the claim without clock ordering", { skip }, async () => {
  const id = await task();
  const earlier = new pg.Client({ connectionString: db!.url });
  await earlier.connect();
  try {
    await earlier.query("BEGIN");
    await earlier.query("SELECT txid_current()");
    const claimId = await claim(id);
    // Model the same atomic invalidation as updateTaskRow, from a transaction
    // that started before the claim but did not write the task until after it.
    await earlier.query(`UPDATE "AgentTask" SET response='later write from older transaction', "dispatchClaimId"=NULL WHERE id=$1`, [id]);
    await earlier.query("COMMIT");
    assert.equal(await finish(id, claimId), false);
    const { rows: [current] } = await db!.raw.query(`SELECT response FROM "AgentTask" WHERE id=$1`, [id]);
    assert.equal(current.response, "later write from older transaction");
  } finally {
    await earlier.query("ROLLBACK");
    await earlier.end();
  }
});

test("assignee-only A -> B -> A PATCHes invalidate the original claim", { skip }, async () => {
  const id = await task();
  const claimId = await claim(id);
  await handler.TaskUpdateHandler.run(actor, (ctx) => ctx.patchTask({ taskId: id, fields: { agentBotId: "bot-b" } }));
  await handler.TaskUpdateHandler.run(actor, (ctx) => ctx.patchTask({ taskId: id, fields: { agentBotId: "bot-a" } }));
  assert.equal(await finish(id, claimId), false);
  const { rows: [current] } = await db!.raw.query(`SELECT status, "agentBotId", "dispatchClaimId" FROM "AgentTask" WHERE id=$1`, [id]);
  assert.equal(current.status, "IN_PROGRESS");
  assert.equal(current.agentBotId, "bot-a");
  assert.equal(current.dispatchClaimId, null);
});

test("focus-only, position-only and empty writes retain the claim", { skip }, async () => {
  const id = await task();
  const claimId = await claim(id);
  await handler.TaskUpdateHandler.run(actor, (ctx) =>
    ctx.patchTask({ taskId: id, fields: {}, focus: { on: true, placement: "bottom" } }));
  await handler.TaskUpdateHandler.run(actor, (ctx) => ctx.patchTask({ taskId: id, fields: {}, position: 3 }));
  await handler.TaskUpdateHandler.run(actor, (ctx) => ctx.patchTask({ taskId: id, fields: {} }));
  assert.equal(await finish(id, claimId), true);
});

for (const failed of [false, true]) {
  test(`embedding-only raw UPDATE preserves service ${failed ? "failure" : "answer"} settlement`, { skip }, async () => {
    const id = await task();
    const claimId = await claim(id);
    const session = randomUUID();
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
    const fetchImpl = (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path === "/v1/settings") return json({ settings: [] });
      if (path === "/v1/prompts/agents.task_execution") return json({ body: "{{task_context}}" });
      if (path === "/v1/sessions") return json({ session_id: session, bot_id: "bot-a", user_id: "fixture-user", status: "archived", rotated: false });
      if (path === "/v1/inter-bot-deliveries") return json({ detail: { error: "target_not_durable" } }, 422);
      if (path === "/v1/chat/completions") {
        // The exact four columns updated by taskEmbeddings.ts reconciliation.
        await db!.raw.query(`
          UPDATE "AgentTask" SET
            embedding=array_fill(0::real, ARRAY[384])::vector,
            "responseEmbedding"=array_fill(0::real, ARRAY[384])::vector,
            "embeddingTextHash"='fixture-hash', "embeddingUpdatedAt"=now()
          WHERE id=$1`, [id]);
        return failed ? json({ error: "fixture failure" }, 400) : json({ choices: [{ message: { content: "fixture answer" } }] });
      }
      throw new Error(`Unexpected fixture path ${path}`);
    }) as typeof fetch;
    await dispatch({
      taskId: id, botId: "bot-a", userId: "fixture-user", claimId,
      fallbackOrigin: "http://fixture", fetchImpl, resolveLlmUrlImpl: async () => "http://fixture",
    });
    const { rows: [current] } = await db!.raw.query(`SELECT status, response, "dispatchClaimId", "embeddingTextHash" FROM "AgentTask" WHERE id=$1`, [id]);
    assert.equal(current.status, failed ? "FAILED" : "REVIEW");
    assert.match(current.response, failed ? /fixture failure/ : /fixture answer/);
    assert.equal(current.embeddingTextHash, "fixture-hash");
    assert.equal(current.dispatchClaimId, null, "settlement consumes the claim");
  });
}

test("a claim and its finish enter the history, and the text they replace is kept", { skip }, async () => {
  const id = await task();
  await db!.raw.query(`UPDATE "AgentTask" SET status='FAILED', response='first answer' WHERE id=$1`, [id]);
  assert.equal(await finish(id, await claim(id)), true);
  const { rows: moves } = await db!.raw.query(
    `SELECT meta->>'from' AS "from", meta->>'to' AS "to" FROM "AgentActivity"
     WHERE "taskId"=$1 AND type='task.status_changed' ORDER BY "createdAt", id`, [id]);
  assert.deepEqual(moves.map((m) => `${m.from} ${m.to}`).sort(),
    ["FAILED IN_PROGRESS", "IN_PROGRESS REVIEW"]);
  const { rows: kept } = await db!.raw.query(
    `SELECT value FROM "AgentTaskTextRevision" WHERE "taskId"=$1 AND field='response'`, [id]);
  assert.deepEqual(kept.map((r) => r.value), ["first answer"]);
});
