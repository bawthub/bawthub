// TASK-3976: POST /dispatch is the one way to start a bot, against real
// PostgreSQL (pgTestDatabase.ts: TENANT_PG_TEST_URL must be a THROWAWAY cluster).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { setServiceCaller } from "../lib/identity/serviceCaller";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";

let db: PgTestDatabase | undefined;
let app: Hono<AppEnv>;
let caller: "person" | "bot" = "person";
let refuse: number | null = null;
const sent: Array<{ target_bot_id: string; message: string; session_id: string }> = [];
let seq = 0;

const llm = (async (input: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(input)).pathname;
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, string> : {};
  if (path.startsWith("/v1/prompts/")) return Response.json({ body: `${path.split(".").at(-1)}: {task_context} {review_comment} {previous_response}` });
  if (path === "/v1/sessions") return Response.json({ session_id: randomUUID(), rotated: false });
  if (path === "/v1/inter-bot-deliveries" && init?.method === "POST") {
    if (refuse) return Response.json({ detail: "bot is off" }, { status: refuse });
    sent.push(body as never);
    return Response.json({
      success: true, delivery_id: `d-${sent.length}`, user_message_id: body.user_message_id, target_bot_id: body.target_bot_id,
      author: { entity_type: body.author_entity_type, entity_id: body.author_entity_id }, owner_user_id: body.owner_user_id,
    }, { status: 202 });
  }
  return Response.json({ settings: [] });
}) as typeof fetch;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t3976");
  process.env.DATABASE_URL = db.url;
  process.env.BAWTHUB_LLM_URL = "http://llm";
  globalThis.fetch = llm;
  mock.module("../lib/taskWrites/publish", { namedExports: { publishTaskChanged: async () => {} } });
  const botInfo = await import("../lib/botInfo");
  mock.module("../lib/botInfo", { namedExports: {
    ...botInfo, getBotInfo: async (slug: string) => ({ slug, tags: ["coder"], agent_backend: "claude-code" }), getBotDefaultModel: async () => null,
  } });
  const { taskRoutes } = await import("./tasks");
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setRequestUser(c, { id: "operator", email: null, via: "picker" });
    if (caller === "bot") setServiceCaller(c, { kind: "bot", botId: "coord", verified: true } as Parameters<typeof setServiceCaller>[1]);
    await next();
  });
  app.route("/", taskRoutes);
});

beforeEach(() => { sent.length = 0; refuse = null; caller = "person"; });

after(async () => {
  if (skip) return;
  const { prisma } = await import("../lib/prisma");
  await prisma.$disconnect();
  await db?.close();
});

async function card(status: string, response: string | null = null): Promise<string> {
  const id = `dispatch-route-${++seq}`;
  await db!.raw.query(
    `INSERT INTO "AgentTask" ("id","shortId","title","description","status","response","agentBotId","updatedAt")
     VALUES ($1,$2,'Fixture','Do the work',$3,$4,'coder',now())`, [id, `TASK-${397600 + seq}`, status, response]);
  return id;
}

const read = async (id: string) =>
  (await db!.raw.query<{ status: string; response: string | null }>(`SELECT status::text AS status, response FROM "AgentTask" WHERE id=$1`, [id])).rows[0];

const post = (path: string, body: object) => app.request(`/api/tasks/tasks/${path}`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
const dispatch = (id: string, body: object = {}) => post(`${id}/dispatch`, { botId: "coder", ...body });

test("each mode claims its status and sends its own prompt with the note, once", { skip }, async () => {
  for (const [mode, from, claimed, prompt] of [
    ["execute", "QUEUED", "IN_PROGRESS", /^task_execution: [\s\S]*Do the work[\s\S]*## Additional instructions\n\nmy note$/],
    ["plan", "QUEUED", "PLANNING", /^task_spec: [\s\S]*## Additional instructions\n\nmy note$/],
    ["review", "REVIEW", "IN_PROGRESS", /^review: [\s\S]*my note the last result$/],
  ] as const) {
    const id = await card(from, "the last result");
    const res = await dispatch(id, { mode, note: "my note" });
    assert.equal(res.status, 200, mode);
    assert.equal((await read(id)).status, claimed);
    assert.equal(sent.length, 1);
    assert.match(sent[0].message, prompt);
    sent.length = 0;
  }
});

test("a bad mode, and a review without feedback, change nothing", { skip }, async () => {
  const id = await card("REVIEW");
  assert.equal((await dispatch(id, { mode: "ship" })).status, 400);
  assert.equal((await dispatch(id, { mode: "review", note: " " })).status, 400);
  assert.equal((await read(id)).status, "REVIEW");
  assert.equal(sent.length, 0);
});

test("finished work runs again only when a person asks for it", { skip }, async () => {
  const id = await card("COMPLETED");
  assert.equal((await dispatch(id)).status, 409);
  caller = "bot";
  assert.equal((await dispatch(id, { reopen: true })).status, 409);
  caller = "person";
  assert.equal((await dispatch(id, { reopen: true })).status, 200);
  assert.equal((await read(id)).status, "IN_PROGRESS");
});

test("a refused send answers with the reason and fails the card", { skip }, async () => {
  refuse = 422;
  const id = await card("QUEUED");
  const res = await dispatch(id, { mode: "plan" });
  assert.equal(res.status, 502);
  assert.match((await res.json() as { error: string }).error, /bot is off/);
  const after = await read(id);
  assert.equal(after.status, "FAILED");
  assert.match(after.response ?? "", /bot is off/);
});

test("runs share the card's thread until one asks for a fresh one, which the next continues", { skip }, async () => {
  const id = await card("QUEUED");
  for (const freshContext of [false, false, true, false]) await dispatch(id, { freshContext });
  const [first, second, fresh, next] = sent.map((s) => s.session_id);
  assert.equal(second, first);
  assert.notEqual(fresh, first);
  assert.equal(next, fresh);
});

test("a waiting handoff doesn't follow a dispatch as a second message", { skip }, async () => {
  const { TaskUpdateHandler } = await import("../lib/taskWrites/handler");
  const handoff = await import("../lib/taskHandoff");
  const id = await card("QUEUED");
  await TaskUpdateHandler.run({ actorType: "bot", actorId: "coord" }, (ctx) => handoff.markAssignment(ctx, {
    taskId: id, projectId: null, fromBotId: null, toBotId: "coder", status: "QUEUED",
  }, false));
  assert.equal((await dispatch(id)).status, 200);
  await handoff.pumpHandoffs("coder", { ownerId: "operator" });
  assert.equal(sent.filter((s) => s.message.includes("assigned to you")).length, 0);
  assert.equal(sent.length, 1);
});

test("Copy Prompt returns the prompt and starts nothing", { skip }, async () => {
  const id = await card("REVIEW", "the last result");
  const res = await post(`${id}/dispatch/prompt`, { mode: "review", note: "fix it" });
  assert.match((await res.json() as { prompt: string }).prompt, /fix it the last result$/);
  assert.equal((await read(id)).status, "REVIEW");
  assert.equal(sent.length, 0);
});
