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

const opts = (focusTaskId?: string) => ({ userId: "operator", assignedBy: "coord", focusTaskId, llmUrl: "http://llm", fetchImpl });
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

  // WAITING frees the bot (it doesn't count toward the one-card limit).
  await handler.TaskUpdateHandler.run({ actorType: "bot", actorId: "busy-bot" }, (ctx) => ctx.patchTask({
    taskId: first.id, fields: { status: "WAITING", waitingOn: "RELEASE", waitingReason: "next release" },
  }));
  assert.equal(handoff.freedBot({ status: "IN_PROGRESS", botId: "busy-bot" }, { status: "WAITING", botId: "busy-bot" }), "busy-bot");
  // TASK-3136: the write that freed the bot isn't the assigner; the card's assigner still is.
  const next = await handoff.pumpHandoffs("busy-bot", { ...opts(), assignedBy: "the task board", focusTaskId: undefined });
  assert.equal(next?.state, "delivered");
  assert.equal(await statusOf(second.id), "IN_PROGRESS");
  assert.equal(sentTo("busy-bot").length, 2);
  const later = sentTo("busy-bot")[1];
  assert.equal(later.sender, "coord");
  assert.equal(later.author, "bot:coord");
  assert.match(later.message, /assigned to you by coord/);
});

test("TASK-3136: a bot's assignment reads as that bot; a person's reads as them", { skip }, async () => {
  const byBot = await assign("author-bot");
  await handoff.pumpHandoffs("author-bot", opts(byBot.id));
  assert.equal(sentTo("author-bot")[0].sender, "coord");
  assert.equal(sentTo("author-bot")[0].author, "bot:coord");
  const byPerson = await assign("person-bot", "QUEUED", false, { actorType: "user", actorId: "operator" });
  await handoff.pumpHandoffs("person-bot", opts(byPerson.id));
  assert.equal(sentTo("person-bot")[0].sender, "person-bot");
  assert.equal(sentTo("person-bot")[0].author, "user:operator");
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

test("the assignee picking the card up itself first cancels the delivery", { skip }, async () => {
  const card = await assign("eager-bot");
  await handler.TaskUpdateHandler.run({ actorType: "bot", actorId: "eager-bot" }, async (ctx) => {
    await ctx.patchTask({ taskId: card.id, fields: { status: "IN_PROGRESS" } });
    await handoff.markClaimedByAssignee(ctx, card.id, "eager-bot");
  });
  assert.equal(await handoff.pumpHandoffs("eager-bot", opts(card.id)), null);
  assert.equal(sentTo("eager-bot").length, 0);
});

test("a refused delivery is reported, not retried", { skip }, async () => {
  const card = await assign("chat-bot");
  const refuse = (async () => new Response(JSON.stringify({ detail: { error: "target_not_durable" } }), { status: 422 })) as unknown as typeof fetch;
  const result = await handoff.pumpHandoffs("chat-bot", { ...opts(card.id), fetchImpl: refuse });
  assert.equal(result?.state, "failed");
  assert.equal(await handoff.pumpHandoffs("chat-bot", opts(card.id)), null);
});
