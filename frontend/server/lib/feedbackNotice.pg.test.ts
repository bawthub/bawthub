// TASK-4007: feedback reaches a coordinator once, and a fixed item closes.
// Real migrations, stubbed llm-bawt. Set TENANT_PG_TEST_URL to a THROWAWAY
// cluster; the database tests are skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";
import { setRequestUser, setSignInStatus } from "./identity/requestUser";
import { setServiceCaller } from "./identity/serviceCaller";
import type { TaskDispatchDeliveryRequest, TaskDispatchSubmission } from "./taskDispatchDelivery";

let db: PgTestDatabase | undefined;
let notices: typeof import("./feedbackNotice");
let prisma: typeof import("./prisma")["prisma"];
let app: Hono;

before(async () => {
  // Set before any import reads them. Requests send for real; an unreachable
  // llm-bawt leaves the notice owed.
  process.env.BAWTHUB_LLM_URL = "http://127.0.0.1:9";
  if (skip) { notices = await import("./feedbackNotice"); return; }
  db = await createPgTestDatabase("t4007fb");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("./prisma"));
  notices = await import("./feedbackNotice");
  const { feedbackRoutes } = await import("../routes/feedback");
  const { avatarClipVoteRoutes } = await import("../routes/avatar-clip-votes");
  app = new Hono();
  app.use("*", async (c, next) => {
    const user = c.req.header("test-user"), bot = c.req.header("test-bot");
    if (user) setRequestUser(c, { id: user, email: null, via: "session", role: c.req.header("test-role") });
    if (c.req.header("test-role")) setSignInStatus(c, "user");
    if (bot) setServiceCaller(c, { kind: "bot", botId: bot, verified: true });
    await next();
  });
  app.route("/", feedbackRoutes);
  app.route("/", avatarClipVoteRoutes);
});

after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  await db?.close();
});

beforeEach(async () => { if (!skip) await db!.raw.query(`DELETE FROM "Feedback"`); });

const said = (over = {}) => ({ text: "", rating: null, reasons: [], imageAssetId: null, ...over });

test("what counts as news", () => {
  const { feedbackIsNews } = notices;
  assert.ok(feedbackIsNews("viewer", said({ text: "Too narrow" })));
  assert.ok(feedbackIsNews("viewer", said({ rating: "down", reasons: ["too_fast"] })));
  assert.ok(!feedbackIsNews("viewer", said({ rating: "up" })), "plain thumbs up");
  assert.ok(feedbackIsNews("viewer", said({ rating: "up", text: "Love it" }), said({ rating: "up" })), "text added later");
  const down = said({ rating: "down", reasons: ["too_fast", "looks_broken"] });
  assert.ok(!feedbackIsNews("viewer", said({ rating: "down", reasons: ["looks_broken", "too_fast"] }), down), "same again");
  assert.ok(!feedbackIsNews("browser-check", said({ text: "probe" })), "a bot's UI check");
});

function stub(...outcomes: TaskDispatchSubmission["kind"][]) {
  const sent: TaskDispatchDeliveryRequest[] = [];
  return {
    sent,
    holders: async (capability: string) => { assert.equal(capability, "coordinate"); return [{ slug: "helper" }]; },
    submit: async (req: TaskDispatchDeliveryRequest): Promise<TaskDispatchSubmission> => {
      sent.push(req);
      const kind = outcomes.shift() ?? "queued";
      if (kind === "queued") return { kind, receipt: { deliveryId: "d1", triggerMessageId: req.triggerMessageId, botId: req.botId, userId: req.userId, status: "queued" } };
      return kind === "not_durable" ? { kind } : { kind, reason: `${kind} by stub` };
    },
  };
}

const call = (path: string, method: string, body: unknown, headers: Record<string, string>) =>
  app.request(path, { method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const viewer = { "test-user": "viewer" };
const row = (id: string) => prisma.feedback.findUniqueOrThrow({ where: { id } });
const vote = async (over = {}) => {
  const res = await call("/api/avatar/clip-votes", "POST", { modelPath: "/m.vrm", clipId: "idle-1", clipLabel: "Idle 1", slot: "idle", speed: 1, verdict: "down", reasons: ["looks_broken"], ...over }, viewer);
  assert.equal(res.status, 201);
  return ((await res.json()) as { vote: { id: string } }).vote.id;
};
const owed = async (id: string) => notices.feedbackNotice((await row(id)).details)?.triggerMessageId;

test("a feedback line is delivered once, with what the bot needs", { skip }, async () => {
  const res = await call("/api/feedback", "POST", { text: "Column too narrow", page: "/tasks" }, viewer);
  const { item } = (await res.json()) as { item: { id: string } };
  const s = stub("uncertain");
  await notices.sendFeedbackNotice(item.id, s);
  await notices.sendFeedbackNotice(item.id, s);
  await notices.sendFeedbackNotice(item.id, s);
  assert.equal(s.sent.length, 2, "one retry, then nothing owed");
  assert.deepEqual(s.sent[0], s.sent[1], "a retry is the same delivery");
  assert.deepEqual([s.sent[0].botId, s.sent[0].userId, s.sent[0].systemNotice], ["helper", "viewer", true]);
  for (const part of ["Column too narrow", "/tasks", item.id]) assert.ok(s.sent[0].message.includes(part), part);
});

test("a vote is told when it says something new, and reopens a closed one", { skip }, async () => {
  const id = await vote({ note: "Arms clip" });
  const first = await owed(id);
  assert.ok(first);
  assert.equal(await vote({ note: "Arms clip" }), id);
  assert.equal(await owed(id), first, "the same vote keeps the notice still owed");
  const s = stub();
  await notices.sendFeedbackNotice(id, s);
  assert.match(s.sent[0].message, /Arms clip[\s\S]*Looks broken[\s\S]*Idle 1 \(idle-1\)/);
  await vote({ note: "Arms clip" });
  assert.equal(await owed(id), undefined, "already told");
  const fixed = await call(`/api/feedback/${id}`, "PATCH", { status: "fixed", fixNote: "Moved the arms" }, { "test-bot": "helper" });
  assert.equal(fixed.status, 200);
  await vote({ note: "Still clips" });
  assert.ok(await owed(id));
  assert.equal((await row(id)).status, "open");
});

test("a plain thumbs up is never sent", { skip }, async () => {
  assert.equal(await owed(await vote({ verdict: "up", reasons: [] })), undefined);
});

test("the pose editor's log row is not taken for a vote", { skip }, async () => {
  const log = await prisma.feedback.create({ data: { text: "Edited", page: "/avatar", userId: "viewer", subjectKind: "avatar_clip", subjectScope: "/m.vrm", subjectId: "idle-1", details: { kind: "pose_edit" } } });
  assert.notEqual(await vote(), log.id);
});

test("the sweep retries what is still owed", { skip }, async () => {
  const id = await vote();
  const s = stub("not_durable");
  await notices.sweepFeedbackNotices(s);
  assert.equal(s.sent.length, 0, "the first minute is the request's own");
  const later = new Date(Date.now() + 120_000);
  await notices.sweepFeedbackNotices(s, later);
  await notices.sweepFeedbackNotices(s, later);
  await notices.sweepFeedbackNotices(s, later);
  assert.equal(s.sent.length, 2);
  assert.equal(await owed(id), undefined);
});

test("a bot reads the list and closes an item with a note, nothing else", { skip }, async () => {
  const id = await vote();
  const bot = { "test-bot": "helper" };
  const list = await app.request("/api/feedback?status=open", { headers: bot });
  assert.equal(((await list.json()) as { items: unknown[] }).items.length, 1);
  assert.equal((await call(`/api/feedback/${id}`, "PATCH", { status: "fixed" }, bot)).status, 400, "needs a note");
  assert.equal((await call(`/api/feedback/${id}`, "PATCH", { status: "open" }, bot)).status, 403);
  assert.equal((await call(`/api/feedback/${id}`, "PATCH", { status: "fixed", fixNote: "Moved the arms" }, bot)).status, 200);
  const r = await row(id);
  assert.deepEqual([r.status, r.fixNote, r.fixedBy, !!r.doneAt], ["done", "Moved the arms", "helper", true]);
  assert.equal((await app.request(`/api/feedback/${id}`, { method: "DELETE", headers: bot })).status, 401);
});

test("only an admin or a bot reaches other people's feedback", { skip }, async () => {
  const left = (userId: string) => prisma.feedback.create({ data: {
    text: `From ${userId}`, page: "/avatar", userId, subjectKind: "avatar_clip", subjectScope: "/m.vrm", subjectId: "idle-1",
    details: { clipLabel: "Idle 1", slot: "idle", speed: 1 },
  } });
  const [alices, bobs] = [await left("alice"), await left("bob")];
  const alice = { "test-user": "alice", "test-role": "user" };
  const admin = { "test-user": "carol", "test-role": "admin" };
  const bot = { "test-bot": "helper" };
  const texts = async (path: string, headers: Record<string, string>) => (await app.request(path, { headers })).text();
  for (const path of ["/api/feedback?status=all", "/api/feedback?status=all&subjectKind=avatar_clip", "/api/avatar/clip-votes?modelPath=/m.vrm"]) {
    const own = await texts(path, alice);
    assert.match(own, new RegExp(alices.id), path);
    assert.doesNotMatch(own, /bob/, path);
    assert.match(await texts(path, admin), new RegExp(bobs.id), `admin ${path}`);
  }
  assert.match(await texts("/api/feedback?status=all", bot), new RegExp(bobs.id), "bot");

  const close = async (id: string, headers: Record<string, string>) =>
    (await call(`/api/feedback/${id}`, "PATCH", { status: "done" }, headers)).status;
  assert.equal(await close(bobs.id, alice), 404);
  assert.equal((await row(bobs.id)).status, "open");
  assert.equal(await close(alices.id, alice), 200);
  assert.equal(await close(bobs.id, admin), 200);
});

test("a motion recording opens for its own person, an admin or a bot", { skip }, async () => {
  const { id } = await prisma.feedback.create({ data: { text: "", page: "/avatar", userId: "bob", subjectKind: "avatar_motion_recording", subjectId: "r1" } });
  const read = async (headers: Record<string, string>) =>
    (await (await app.request(`/api/feedback/${id}/motion-recording`, { headers })).json() as { error: string }).error;
  const missing = await read({ "test-user": "alice", "test-role": "user" });
  assert.equal(missing, "Not found");
  // The row holds no recording file, so reaching it gets a different answer.
  for (const headers of [{ "test-user": "bob", "test-role": "user" }, { "test-user": "carol", "test-role": "admin" }, { "test-bot": "helper" }]) {
    assert.notEqual(await read(headers as unknown as Record<string, string>), missing);
  }
});

test("feedback is deleted only by the person who left it or an admin", { skip }, async () => {
  const left = () => prisma.feedback.create({ data: { text: "Too dark", page: "/chat", userId: "alice" } });
  const drop = async (id: string, user: string, role: string) => (await app.request(`/api/feedback/${id}`, {
    method: "DELETE", headers: { "test-user": user, "test-role": role } })).status;
  const first = (await left()).id;
  assert.equal(await drop(first, "bob", "user"), 403);
  assert.equal(await prisma.feedback.count({ where: { id: first } }), 1);
  assert.equal(await drop(first, "alice", "user"), 200);
  assert.equal(await drop((await left()).id, "carol", "admin"), 200);
});
