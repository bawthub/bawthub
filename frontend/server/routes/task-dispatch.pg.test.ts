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
let refusal = "bot is off";
/** Set: every accepted delivery reads as this status when looked up. */
let settled: string | null = null;
const deletedThreads = new Set<string>();
const sent: Array<{ target_bot_id: string; message: string; session_id: string }> = [];
const approved: string[] = [];
let seq = 0;

const llm = (async (input: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(input)).pathname;
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, string> : {};
  if (path.startsWith("/v1/prompts/")) return Response.json({ body: `${path.split(".").at(-1)}: {task_context} {review_comment} {previous_response}` });
  if (path.endsWith("/approve")) approved.push(`${path} ${init?.body}`);
  if (path === "/v1/sessions") return Response.json({ session_id: randomUUID(), rotated: false });
  if (path === "/v1/inter-bot-deliveries" && init?.method === "POST") {
    if (refuse) return Response.json({ detail: refusal }, { status: refuse });
    sent.push(body as never);
    return Response.json({
      success: true, delivery_id: `d-${sent.length}`, user_message_id: body.user_message_id, target_bot_id: body.target_bot_id,
      author: { entity_type: body.author_entity_type, entity_id: body.author_entity_id }, owner_user_id: body.owner_user_id,
    }, { status: 202 });
  }
  if (path.startsWith("/v1/sessions/")) return Response.json({}, { status: deletedThreads.has(path.split("/").at(-1)!) ? 410 : 200 });
  if (path.startsWith("/v1/inter-bot-deliveries/") && settled) {
    const id = path.split("/").at(-1)!;
    const body = sent[Number(id.slice(2)) - 1] as unknown as Record<string, string>;
    return Response.json({
      delivery_id: id, user_message_id: body.user_message_id, target_bot_id: body.target_bot_id, status: settled, last_error: "bridge stopped",
      author: { entity_type: body.author_entity_type, entity_id: body.author_entity_id },
    });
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

beforeEach(() => { sent.length = 0; refuse = null; refusal = "bot is off"; settled = null; deletedThreads.clear(); caller = "person"; });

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

test("starting a card that was asking about its design spec approves it", { skip }, async () => {
  const pg = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
  const id = await card("NEEDS_USER", "the last result");
  await db!.raw.query(`UPDATE "AgentTask" SET "specArtifacts"=$2::jsonb, "checkLinks"=$3::jsonb WHERE id=$1`, [
    id, JSON.stringify([{ id: pg, revision: 2 }]), JSON.stringify([{ label: "Mockup", path: `/media/playground?open=${pg}`, steps: ["Look"] }])]);
  assert.equal((await dispatch(id, { mode: "review", note: "go ahead" })).status, 200);
  assert.deepEqual(approved, [`/v1/playground/${pg}/approve {"revision":2,"approved_by":"user"}`]);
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

test("starting a failed card again keeps a real answer and replaces an old error", { skip }, async () => {
  refuse = 422;
  const answered = await card("QUEUED", "the real answer");
  const empty = await card("QUEUED");
  for (const why of ["first reason", "second reason", "third reason"]) {
    refusal = why;
    assert.equal((await dispatch(answered)).status, 502);
    assert.deepEqual(await read(answered), { status: "FAILED", response: "the real answer" });
    await dispatch(empty);
    const row = await read(empty);
    assert.equal(row.status, "FAILED");
    assert.match(row.response ?? "", new RegExp(why));
  }
  // An answer written over the error is a real one from then on.
  await db!.raw.query(`UPDATE "AgentTask" SET response='written since' WHERE id=$1`, [empty]);
  await dispatch(empty);
  assert.equal((await read(empty)).response, "written since");
});

test("a failure from before reasons were recorded is still an old error, and a bot's own failure is not", { skip }, async () => {
  refuse = 422;
  for (const [actorType, actorId, kept] of [["system", "task-dispatch", false], ["bot", "coder", true]] as const) {
    const id = await card("FAILED", "earlier text");
    await db!.raw.query(
      `INSERT INTO "AgentActivity" ("id","type","taskId","actorType","actorId","meta")
       VALUES ($1,'task.status_changed',$2,$3,$4,'{"from":"IN_PROGRESS","to":"FAILED"}')`, [randomUUID(), id, actorType, actorId]);
    await dispatch(id);
    const { response } = await read(id);
    if (kept) assert.equal(response, "earlier text");
    else assert.match(response ?? "", /bot is off/);
  }
});

test("a delivery that dies after it was accepted gives the answer back too", { skip }, async () => {
  const { reconcileTaskDispatchDelivery } = await import("../lib/taskDispatchDelivery");
  const answered = await card("QUEUED", "the real answer");
  const empty = await card("QUEUED");
  for (const _ of [1, 2]) {
    for (const id of [answered, empty]) {
      settled = null;
      assert.equal((await dispatch(id)).status, 200);
      assert.equal((await read(id)).response, null);
      settled = "FAILED";
      await reconcileTaskDispatchDelivery(id);
    }
    assert.deepEqual(await read(answered), { status: "FAILED", response: "the real answer" });
    assert.deepEqual(await read(empty), { status: "FAILED", response: "Dispatch delivery failed: bridge stopped" });
  }
});

test("a card whose thread was deleted starts in a fresh one, which the next run continues", { skip }, async () => {
  const id = await card("QUEUED");
  await dispatch(id);
  deletedThreads.add(sent[0].session_id);
  await dispatch(id);
  await dispatch(id);
  const [first, fresh, next] = sent.map((s) => s.session_id);
  assert.notEqual(fresh, first);
  assert.equal(next, fresh);
  const primary = await db!.raw.query<{ sessionId: string }>(`SELECT "sessionId" FROM "AgentTaskSession" WHERE "taskId"=$1 AND "isPrimary"`, [id]);
  assert.deepEqual(primary.rows.map((row) => row.sessionId), [fresh]);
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
