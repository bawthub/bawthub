// TASK-2898 against real PostgreSQL: assigning a card hands it to the bot
// exactly once. A free bot gets it now (QUEUED -> IN_PROGRESS, one delivery);
// a busy bot gets it when its IN_PROGRESS card ends; a held card, a card the
// bot assigned itself, and a card queued before handoffs existed never start
// on their own. Applies the real migrations to a fresh database
// (pgTestDatabase.ts: TENANT_PG_TEST_URL must be a THROWAWAY cluster).
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let handler: typeof import("./taskWrites/handler");
let handoff: typeof import("./taskHandoff");
let seq = 0;
const sent: Array<{ target: string; userMessageId: string; message: string; sender?: string; author?: string }> = [];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t2898");
  process.env.DATABASE_URL = db.url;
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {} } });
  // The hook on a moved card pumps with its own defaults.
  process.env.BAWTHUB_LLM_URL = "http://llm";
  globalThis.fetch = fetchImpl;
  await db.raw.query(`INSERT INTO "AuthBootstrap" ("id","state","entityId") VALUES ('owner','done','operator')
    ON CONFLICT ("id") DO UPDATE SET "state"='done', "entityId"='operator'`);
  handler = await import("./taskWrites/handler");
  handoff = await import("./taskHandoff");
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db?.close();
});

/** A stand-in llm-bawt that accepts every delivery, echoing the identity it was given. */
const fetchImpl = (async (_url: string, init: { body: string }) => {
  const body = JSON.parse(init.body);
  sent.push({ target: body.target_bot_id, userMessageId: body.user_message_id, message: body.message,
    sender: body.sender_bot_id, author: `${body.author_entity_type}:${body.author_entity_id}` });
  return new Response(JSON.stringify({
    success: true, delivery_id: `d-${sent.length}`, user_message_id: body.user_message_id,
    target_bot_id: body.target_bot_id, author: { entity_type: body.author_entity_type, entity_id: body.author_entity_id },
    ...(body.owner_user_id ? { owner_user_id: body.owner_user_id } : {}),
  }), { status: 202 });
}) as unknown as typeof fetch;

const opts = (focusTaskId?: string) => ({ ownerId: "operator", focusTaskId, llmUrl: "http://llm", fetchImpl });
const coord = { actorType: "bot", actorId: "coord" } as const;

async function assign(botId: string, status = "QUEUED", hold = false, actor: { actorType: "bot" | "user"; actorId: string } = coord) {
  seq += 1;
  return handler.TaskUpdateHandler.run(actor, async (ctx) => {
    const created = await ctx.createTask({ title: `Fixture ${seq}`, status, agentBotId: botId, priority: "MEDIUM" });
    const mark = await handoff.markAssignment(ctx, {
      taskId: created.id, projectId: null, fromBotId: null, toBotId: botId, status: created.status,
    }, hold);
    return { id: created.id, shortId: created.shortId, mark };
  });
}

async function statusOf(id: string): Promise<string> {
  const { rows } = await db!.raw.query<{ status: string }>(`SELECT "status"::text AS status FROM "AgentTask" WHERE id=$1`, [id]);
  return rows[0].status;
}

async function receiptOf(id: string): Promise<Record<string, unknown> | undefined> {
  const { rows } = await db!.raw.query<{ meta: Record<string, unknown> }>(
    `SELECT meta FROM "AgentActivity" WHERE "taskId"=$1 AND type='task.dispatch_delivery' ORDER BY "createdAt" DESC LIMIT 1`, [id]);
  return rows[0]?.meta;
}

async function until(ready: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail("timed out");
}

function sentTo(bot: string) {
  return sent.filter((s) => s.target === bot);
}

test("a free bot is handed the card once and it moves to IN_PROGRESS", { skip }, async () => {
  const card = await assign("free-bot");
  const result = await handoff.pumpHandoffs("free-bot", opts(card.id));
  assert.equal(result?.state, "delivered");
  assert.equal(await statusOf(card.id), "IN_PROGRESS");
  assert.equal(sentTo("free-bot").length, 1);
  assert.match(sentTo("free-bot")[0].message, new RegExp(card.shortId));
  // A second pump (a retry, a later write) sends nothing more.
  assert.equal(await handoff.pumpHandoffs("free-bot", opts(card.id)), null);
  assert.equal(sentTo("free-bot").length, 1);
});

test("a card assigned straight into IN_PROGRESS is delivered without waiting", { skip }, async () => {
  const card = await assign("direct-bot", "IN_PROGRESS");
  const result = await handoff.pumpHandoffs("direct-bot", opts(card.id));
  assert.equal(result?.state, "delivered");
  assert.equal(sentTo("direct-bot").length, 1);
});

test("a busy bot gets the card when its current one leaves IN_PROGRESS", { skip }, async () => {
  const first = await assign("busy-bot");
  await handoff.pumpHandoffs("busy-bot", opts(first.id));
  const second = await assign("busy-bot", "QUEUED");
  const waiting = await handoff.pumpHandoffs("busy-bot", opts(second.id));
  assert.deepEqual(waiting, { state: "queued_behind", botId: "busy-bot", behind: first.shortId });
  assert.equal(await statusOf(second.id), "QUEUED");
  assert.equal(sentTo("busy-bot").length, 1);

  // WAITING frees the bot (it doesn't count toward the one-card limit): the
  // write itself hands over the next card, whoever made it and however.
  await handler.TaskUpdateHandler.run({ actorType: "bot", actorId: "busy-bot" }, (ctx) => ctx.patchTask({
    taskId: first.id, fields: { status: "WAITING", waitingOn: "RELEASE", waitingReason: "next release" },
  }));
  await until(async () => (await receiptOf(second.id))?.status === "queued");
  assert.equal(await statusOf(second.id), "IN_PROGRESS");
  assert.equal(sentTo("busy-bot").length, 2);
  // TASK-3136: the write that freed the bot isn't the assigner; the card's assigner still is.
  const later = sentTo("busy-bot")[1];
  assert.equal(later.sender, "coord");
  assert.equal(later.author, "bot:coord");
  assert.match(later.message, /assigned to you by coord/);
});

test("TASK-3136: a bot's assignment reads as that bot; a person's reads as System", { skip }, async () => {
  const byBot = await assign("author-bot");
  await handoff.pumpHandoffs("author-bot", opts(byBot.id));
  assert.equal(sentTo("author-bot")[0].sender, "coord");
  assert.equal(sentTo("author-bot")[0].author, "bot:coord");
  const byPerson = await assign("person-bot", "QUEUED", false, { actorType: "user", actorId: "operator" });
  await handoff.pumpHandoffs("person-bot", opts(byPerson.id));
  assert.equal(sentTo("person-bot")[0].sender, "system");
  assert.equal(sentTo("person-bot")[0].author, "bot:system");
});

test("held, self-assigned and pre-existing queued cards never start on their own", { skip }, async () => {
  const held = await assign("quiet-bot", "QUEUED", true);
  assert.deepEqual(held.mark, { botId: "quiet-bot", held: true });
  const self = await assign("quiet-bot", "QUEUED", false, { actorType: "bot", actorId: "quiet-bot" });
  assert.equal(self.mark, null);
  seq += 1;
  await db!.raw.query(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","agentBotId","updatedAt") VALUES ($1,$2,'Legacy',$3,$4,now())`,
    [`t2898-legacy-${seq}`, `TASK-${28980 + seq}`, "QUEUED", "quiet-bot"]);
  assert.equal(await handoff.pumpHandoffs("quiet-bot", opts()), null);
  assert.equal(sentTo("quiet-bot").length, 0);
  assert.equal(await statusOf(held.id), "QUEUED");
});

test("a closed card reopened for the same owner is handed over again", { skip }, async () => {
  const reopen = (id: string, actor: { actorType: "bot" | "user"; actorId: string }, status = "IN_PROGRESS") =>
    handler.TaskUpdateHandler.run(actor, async (ctx) => {
      const result = await ctx.patchTask({ taskId: id, fields: { status } });
      return handoff.markAssignment(ctx, {
        taskId: id, projectId: null, fromBotId: result.fromAgentBotId, toBotId: result.task.agentBotId,
        status: result.task.status, fromStatus: result.fromStatus,
      }, false);
    });
  const card = await assign("reopen-bot", "COMPLETED");
  assert.deepEqual(await reopen(card.id, coord), { botId: "reopen-bot", held: false });
  // Already live for its owner: another status write hands nothing over.
  assert.equal(await reopen(card.id, coord, "QUEUED"), null);
  // The owner reopening its own card is already holding it.
  const own = await assign("reopen-bot", "COMPLETED");
  assert.equal(await reopen(own.id, { actorType: "bot", actorId: "reopen-bot" }), null);
});

test("TASK-3969: starting a waiting card with hold drops its handoff, so the caller's message is the only one", { skip }, async () => {
  const first = await assign("popup-bot");
  await handoff.pumpHandoffs("popup-bot", opts(first.id));
  const second = await assign("popup-bot");
  assert.equal((await handoff.pumpHandoffs("popup-bot", opts(second.id)))?.state, "queued_behind");
  const start = () => handler.TaskUpdateHandler.run({ actorType: "user", actorId: "operator" }, async (ctx) => {
    const result = await ctx.patchTask({ taskId: second.id, fields: { status: "IN_PROGRESS" } });
    return handoff.markAssignment(ctx, {
      taskId: second.id, projectId: null, fromBotId: result.fromAgentBotId, toBotId: result.task.agentBotId,
      status: result.task.status, fromStatus: result.fromStatus,
    }, true);
  });
  assert.deepEqual(await start(), { botId: "popup-bot", held: true });
  assert.equal(await start(), null); // nothing is waiting any more
  assert.equal(await handoff.pumpHandoffs("popup-bot", opts()), null);
  assert.equal(sentTo("popup-bot").length, 1);
});

test("the assignee picking the card up itself first cancels the delivery", { skip }, async () => {
  const card = await assign("eager-bot");
  await handler.TaskUpdateHandler.run({ actorType: "bot", actorId: "eager-bot" }, async (ctx) => {
    await ctx.patchTask({ taskId: card.id, fields: { status: "IN_PROGRESS" } });
    await handoff.markClaimedByAssignee(ctx, card.id, "eager-bot");
  });
  assert.equal(await handoff.pumpHandoffs("eager-bot", opts(card.id)), null);
  assert.equal(sentTo("eager-bot").length, 0);
});

test("a refused delivery puts the card back in the queue with the reason, and isn't retried", { skip }, async () => {
  const card = await assign("chat-bot");
  const refuse = (async () => new Response(JSON.stringify({ detail: { error: "target_not_durable" } }), { status: 422 })) as unknown as typeof fetch;
  const result = await handoff.pumpHandoffs("chat-bot", { ...opts(card.id), fetchImpl: refuse });
  assert.equal(result?.state, "failed");
  assert.equal(await statusOf(card.id), "QUEUED");
  const receipt = await receiptOf(card.id);
  assert.deepEqual([receipt?.status, receipt?.origin, receipt?.botId, receipt?.reason],
    ["failed", "handoff", "chat-bot", "The bot takes no durable agent turns"]);
  assert.equal(await handoff.pumpHandoffs("chat-bot", opts(card.id)), null);
});

test("a handoff nobody started goes back to the queue when its delivery is cancelled; a started one keeps its card", { skip }, async () => {
  const { reconcileTaskDispatchDelivery } = await import("./taskDispatchDelivery");
  for (const [bot, startedAt, expected] of [["unread-bot", null, "QUEUED"], ["reading-bot", "2026-01-01T00:00:00Z", "IN_PROGRESS"]] as const) {
    const card = await assign(bot);
    await handoff.pumpHandoffs(bot, opts(card.id));
    const receipt = (await receiptOf(card.id))!;
    globalThis.fetch = (async () => Response.json({
      delivery_id: receipt.deliveryId, target_bot_id: bot, user_message_id: receipt.triggerMessageId,
      author: { entity_type: "bot", entity_id: "coord" }, status: "CANCELLED", dispatch_started_at: startedAt,
    })) as typeof fetch;
    try {
      assert.equal((await reconcileTaskDispatchDelivery(card.id))?.status, "cancelled");
    } finally { globalThis.fetch = fetchImpl; }
    assert.equal(await statusOf(card.id), expected, bot);
  }
});

test("an uncertain handoff settles with nobody opening the card: resent once if it never arrived, never if it did", { skip }, async () => {
  const { sweepTaskDispatches } = await import("./taskDispatchDelivery");
  const drop = (async () => { throw new Error("connection reset"); }) as unknown as typeof fetch;
  const age = (id: string) => db!.raw.query(
    `UPDATE "AgentActivity" SET "createdAt" = "createdAt" - interval '6 minutes' WHERE "taskId"=$1`, [id]);
  const claimOf = async (id: string) => (await db!.raw.query<{ claim: string }>(
    `SELECT "dispatchClaimId" AS claim FROM "AgentTask" WHERE id=$1`, [id])).rows[0].claim;
  let admitted: unknown[] = [];
  let dropSends = false;
  // Lookups answer from [admitted]; a POST is a real send unless the connection is down.
  globalThis.fetch = (async (url: string, init?: { method?: string; body: string }) => {
    if (init?.method !== "POST") return Response.json({ deliveries: admitted, total: admitted.length });
    return dropSends ? drop(url) : fetchImpl(url, init as never);
  }) as unknown as typeof fetch;
  try {
    // Admitted, but the acceptance was lost.
    const arrived = await assign("arrived-bot");
    assert.equal((await handoff.pumpHandoffs("arrived-bot", { ...opts(arrived.id), fetchImpl: drop }))?.state, "failed");
    const trigger = await claimOf(arrived.id);
    admitted = [{ delivery_id: "d-arrived", idempotency_key: trigger, user_message_id: trigger, target_bot_id: "arrived-bot",
      author: { entity_type: "bot", entity_id: "coord" }, status: "QUEUED" }];
    await age(arrived.id);
    await sweepTaskDispatches();
    assert.deepEqual([(await receiptOf(arrived.id))?.deliveryId, await statusOf(arrived.id)], ["d-arrived", "IN_PROGRESS"]);
    assert.equal(sentTo("arrived-bot").length, 0, "no second message");

    // Never admitted: kept inside the grace period, then sent once.
    admitted = [];
    const lost = await assign("lost-bot");
    await handoff.pumpHandoffs("lost-bot", { ...opts(lost.id), fetchImpl: drop });
    await sweepTaskDispatches();
    assert.deepEqual([await statusOf(lost.id), sentTo("lost-bot").length], ["IN_PROGRESS", 0]);
    await age(lost.id);
    await sweepTaskDispatches();
    await until(async () => (await receiptOf(lost.id))?.status === "queued");
    assert.deepEqual([await statusOf(lost.id), sentTo("lost-bot").length], ["IN_PROGRESS", 1]);
    await sweepTaskDispatches();
    assert.equal(sentTo("lost-bot").length, 1);

    // The resend is lost too: the card is released with the reason, and the bot's next card goes.
    const dead = await assign("dead-bot");
    await handoff.pumpHandoffs("dead-bot", { ...opts(dead.id), fetchImpl: drop });
    const first = await claimOf(dead.id);
    await age(dead.id);
    dropSends = true;
    await sweepTaskDispatches();
    await until(async () => { const claim = await claimOf(dead.id); return !!claim && claim !== first; });
    const next = await assign("dead-bot");
    assert.equal((await handoff.pumpHandoffs("dead-bot", opts(next.id)))?.state, "queued_behind");
    await age(dead.id);
    dropSends = false;
    await sweepTaskDispatches();
    await until(async () => (await statusOf(next.id)) === "IN_PROGRESS" && sentTo("dead-bot").length === 1);
    assert.equal(await statusOf(dead.id), "QUEUED");
    assert.match(String((await receiptOf(dead.id))?.reason), /No delivery was admitted/);
  } finally { globalThis.fetch = fetchImpl; }
});

test("the server's own timer settles a lost handoff with the monitor writer off, and two servers send it once", { skip }, async () => {
  const { startTaskDispatchSweep } = await import("./taskDispatchDelivery");
  const writer = process.env.BAWTHUB_MONITORS_WRITER;
  process.env.BAWTHUB_MONITORS_WRITER = "0";
  const drop = (async () => { throw new Error("connection reset"); }) as unknown as typeof fetch;
  globalThis.fetch = (async (url: string, init?: { method?: string; body: string }) => init?.method === "POST"
    ? fetchImpl(url, init as never) : Response.json({ deliveries: [], total: 0 })) as unknown as typeof fetch;
  const stops: Array<() => void> = [];
  try {
    const lost = await assign("timer-bot");
    await handoff.pumpHandoffs("timer-bot", { ...opts(lost.id), fetchImpl: drop });
    await db!.raw.query(
      `UPDATE "AgentActivity" SET "createdAt" = "createdAt" - interval '6 minutes' WHERE "taskId"=$1`, [lost.id]);
    stops.push(startTaskDispatchSweep(20), startTaskDispatchSweep(20));
    await until(async () => (await receiptOf(lost.id))?.status === "queued");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual([await statusOf(lost.id), sentTo("timer-bot").length], ["IN_PROGRESS", 1]);
  } finally {
    for (const stop of stops) stop();
    // Let a sweep already running finish before the database closes.
    await new Promise((resolve) => setTimeout(resolve, 200));
    globalThis.fetch = fetchImpl;
    if (writer === undefined) delete process.env.BAWTHUB_MONITORS_WRITER;
    else process.env.BAWTHUB_MONITORS_WRITER = writer;
  }
});
