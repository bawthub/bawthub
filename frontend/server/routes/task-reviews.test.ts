import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { createTaskReviewRoutes } from "./task-reviews";
import { createServiceAuth } from "../middleware/serviceAuth";
import type { ReviewInput } from "../lib/taskReviewStore";

const task = { id: "task-1", projectId: null };
const entry = {
  id: "review-1", taskId: task.id, actorType: "user", actorId: "operator",
  stage: "DESIGN" as const, verdict: "REQUEST_CHANGES" as const,
  body: "Please adjust this", targetRevision: null, source: "DIRECT" as const,
  sourceNote: null, idempotencyKey: null, createdAt: new Date("2026-10-17T12:00:00.000Z"),
  reviewerModel: null, reviewerProvider: null, requesterBotId: null, requesterModel: null,
  authorModel: null, authorProvider: null, crossProvider: null, provenance: null, provenanceNotes: [],
  round: 1, rechecksReviewId: null, signedVia: null,
  findings: [],
};
const payload = { stage: "DESIGN", verdict: "REQUEST_CHANGES", body: "Please adjust this" };

function fixture(options: {
  entityId?: string;
  pickedUser?: string;
  ready?: boolean;
  getTask?: (ref: string) => Promise<typeof task | null>;
  append?: (input: ReviewInput, actor: { actorType: string; actorId: string }) => Promise<{ review: typeof entry; replayed: boolean }>;
  list?: (limit: number, cursor?: { taskId: string }) => Promise<{ reviews: typeof entry[]; total: number; nextCursor: string | null }>;
} = {}) {
  const app = new Hono<AppEnv>();
  // Sessions off: today's unverified bot-header attribution.
  app.use("/api/*", createServiceAuth({ sessions: false }));
  app.use("/api/*", async (c, next) => {
    // Stands in for userGuard: a real identity wins; else the picked user.
    const entityId = options.entityId ?? "operator";
    if (entityId !== "_anonymous") setRequestUser(c, { id: entityId, email: null, via: "proxy" });
    else if (options.pickedUser) setRequestUser(c, { id: options.pickedUser, email: null, via: "picker" });
    await next();
  });
  app.route("/", createTaskReviewRoutes({
    ready: async () => options.ready ?? true,
    getTask: options.getTask ?? (async () => task),
    append: async (_task, actor, input) => options.append
      ? options.append(input, actor as { actorType: string; actorId: string })
      : { review: entry, replayed: false },
    list: async (_id, limit, cursor) => options.list
      ? options.list(limit, cursor) : { reviews: [entry], total: 1, nextCursor: null },
  }));
  app.get("/api/tasks/docs", (c) => c.text("Active agents.docs prompt"));
  return app;
}

function post(app: ReturnType<typeof fixture>, body: unknown, id = "TASK-1147") {
  return app.request(`/api/tasks/tasks/${id}/reviews`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

test("POST derives actor from auth context, allows design review outside REVIEW, and never accepts caller identity", async () => {
  let received: { actorType: string; actorId: string; input: ReviewInput } | undefined;
  const app = fixture({
    append: async (input, actor) => {
      received = { input, ...{ actorType: actor.actorType, actorId: actor.actorId } };
      return { review: entry, replayed: false };
    },
  });
  const res = await post(app, { ...payload, targetRevision: "sha256:abc", idempotencyKey: "retry-1" });
  assert.equal(res.status, 201);
  assert.deepEqual(received, { actorType: "user", actorId: "operator", input: { ...payload, targetRevision: "sha256:abc", idempotencyKey: "retry-1" } });
  assert.equal((await res.json() as { taskId: string }).taskId, "task-1");
  const spoofedHeader = await app.request("/api/tasks/tasks/TASK-1147/reviews", {
    method: "POST", headers: { "Content-Type": "application/json", "x-agent-bot-id": "fake-bot" },
    body: JSON.stringify(payload),
  });
  assert.equal(spoofedHeader.status, 201);
  assert.equal(received?.actorType, "user");
  assert.equal(received?.actorId, "operator");
  for (const field of ["actorId", "actorType", "source", "sourceNote", "createdAt", "taskId", "status", "response"]) {
    assert.equal((await post(app, { ...payload, [field]: "spoof" })).status, 400, field);
  }
});

test("POST validates fields, requires reviewer identity, reports missing task, and signals exact replay", async () => {
  const app = fixture();
  for (const value of [null, [], {}, { ...payload, stage: "UNKNOWN" }, { ...payload, verdict: "OK" }, { ...payload, body: " " }, { ...payload, body: "a".repeat(20_001) }, { ...payload, idempotencyKey: "" }]) {
    assert.equal((await post(app, value)).status, 400);
  }
  assert.equal((await post(fixture({ entityId: "_anonymous" }), payload)).status, 401);
  assert.equal((await post(fixture({ getTask: async () => null }), payload)).status, 404);
  const replay = fixture({ append: async () => ({ review: entry, replayed: true }) });
  assert.equal((await post(replay, payload)).status, 200);
});

test("GET bounds the page, verifies task-scoped opaque cursor and returns ordered envelope", async () => {
  let seenLimit = 0;
  const app = fixture({ list: async (limit) => { seenLimit = limit; return { reviews: [entry], total: 2, nextCursor: "opaque" }; } });
  const valid = await app.request("/api/tasks/tasks/TASK-1147/reviews?limit=50");
  assert.equal(valid.status, 200);
  assert.equal(seenLimit, 50);
  const body = await valid.json() as { nextCursor: string; total: number };
  assert.deepEqual(body.nextCursor, "opaque");
  assert.equal(body.total, 2);
  for (const query of ["limit=0", "limit=51", "limit=1junk", "cursor=bogus", "cursor="]) {
    assert.equal((await app.request(`/api/tasks/tasks/TASK-1147/reviews?${query}`)).status, 400, query);
  }
  const wrongCursor = Buffer.from(JSON.stringify({ v: 1, taskId: "other-task", createdAt: "2026-10-17T12:00:00.000Z", id: "review-1" })).toString("base64url");
  assert.equal((await app.request(`/api/tasks/tasks/TASK-1147/reviews?cursor=${wrongCursor}`)).status, 400);
  assert.equal((await fixture({ getTask: async () => null }).request("/api/tasks/tasks/TASK-1147/reviews")).status, 404);
});

test("schema readiness and trusted browser identity gate review writes without changing task actions", async () => {
  const missing = fixture({ ready: false });
  assert.deepEqual(await (await missing.request("/api/tasks/reviews/availability")).json(), { ready: false, canWrite: false });
  assert.equal((await missing.request("/api/tasks/tasks/TASK-1147/reviews")).status, 503);
  assert.equal((await post(missing, payload)).status, 503);

  const anonymous = fixture({ entityId: "_anonymous" });
  assert.deepEqual(await (await anonymous.request("/api/tasks/reviews/availability")).json(), { ready: true, canWrite: false });
  assert.equal((await post(anonymous, payload)).status, 401);
  assert.deepEqual(await (await fixture().request("/api/tasks/reviews/availability")).json(), { ready: true, canWrite: true });
});

test("TASK-1499: availability names the missing columns when the schema is not ready", async () => {
  const status = { ready: false, missing: ["AgentTaskReview.reviewerModel"] };
  const app = new Hono<AppEnv>();
  app.route("/", createTaskReviewRoutes({
    ready: async () => status.ready, status: async () => status,
    getTask: async () => task, list: async () => ({ reviews: [], total: 0, nextCursor: null }),
    append: async () => ({ review: entry, replayed: false }),
  }));
  assert.deepEqual(await (await app.request("/api/tasks/reviews/availability")).json(),
    { ready: false, canWrite: false, missing: ["AgentTaskReview.reviewerModel"] });
  assert.equal((await app.request("/api/tasks/tasks/TASK-1147/reviews")).status, 503, "reads fail closed, not P2022");
  const failed = { ready: false, missing: [] as string[], error: "Review schema check failed" };
  const broken = new Hono<AppEnv>();
  broken.route("/", createTaskReviewRoutes({
    ready: async () => false, status: async () => failed,
    getTask: async () => task, list: async () => ({ reviews: [], total: 0, nextCursor: null }),
    append: async () => ({ review: entry, replayed: false }),
  }));
  assert.deepEqual(await (await broken.request("/api/tasks/reviews/availability")).json(),
    { ready: false, canWrite: false, error: "Review schema check failed" });
});

test("standalone docs include API contract even when generic docs prompt is DB-owned", async () => {
  const res = await fixture().request("/api/tasks/reviews/docs");
  assert.equal(res.status, 200);
  assert.match(await res.text(), /POST \/api\/tasks\/tasks\/\{id\}\/reviews/);
  const generic = await fixture().request("/api/tasks/docs");
  assert.equal(generic.status, 200);
  const text = await generic.text();
  assert.match(text, /^Active agents\.docs prompt/);
  assert.match(text, /POST \/api\/tasks\/tasks\/\{id\}\/reviews/);
});

test("TASK-1413: an unauthenticated picked user (LAN dev) cannot write a review; a bot header still can", async () => {
  let appended = false;
  const picked = fixture({ entityId: "_anonymous", pickedUser: "picked-user", append: async () => { appended = true; return { review: entry, replayed: false }; } });
  assert.deepEqual(await (await picked.request("/api/tasks/reviews/availability")).json(), { ready: true, canWrite: false });
  assert.equal((await post(picked, payload)).status, 401);
  assert.equal(appended, false, "nothing appended for the picked user");
  let actor: { actorType: string; actorId: string } | null = null;
  const bot = fixture({ entityId: "_anonymous", pickedUser: "picked-user", append: async (_i, a) => { actor = a; return { review: entry, replayed: false }; } });
  const res = await bot.request("/api/tasks/tasks/TASK-1147/reviews", {
    method: "POST", headers: { "Content-Type": "application/json", "x-agent-bot-id": "reviewer-bot" }, body: JSON.stringify(payload),
  });
  assert.equal(res.status, 201);
  assert.deepEqual(actor, { actorType: "bot", actorId: "reviewer-bot" });
});

const signed = {
  reviewerModel: "model-r@path-r", reviewerProvider: "vendor-r", requesterBotId: "author-bot",
  requesterModel: "model-a@path-a", authorModel: "model-a@path-a", authorProvider: "vendor-a",
  crossProvider: true, provenance: "signed_turn", provenanceNotes: ["requester_unresolved:none"],
};

function postAsBot(app: ReturnType<typeof fixture>, body: unknown) {
  return app.request("/api/tasks/tasks/TASK-1249/reviews", {
    method: "POST", headers: { "Content-Type": "application/json", "x-agent-bot-id": "reviewer-bot" }, body: JSON.stringify(body),
  });
}

test("TASK-1249: a bot actor records model provenance; browser users never can", async () => {
  const received: ReviewInput[] = [];
  const capture = (input: ReviewInput) => { received.push(input); return Promise.resolve({ review: entry, replayed: false }); };
  const bot = fixture({ entityId: "_anonymous", append: capture });
  // TASK-1615 slice 2: a signed review is recorded only on the internal route.
  const signedRes = await postAsBot(bot, { ...payload, ...signed });
  assert.equal(signedRes.status, 403);
  assert.equal((await signedRes.json() as { code: string }).code, "signed_review_internal_only");
  const unsigned = { provenance: "unsigned", reviewerModel: "model-r@path-r", reviewerProvider: "vendor-r", provenanceNotes: ["author_unresolved:none"] };
  assert.equal((await postAsBot(bot, { ...payload, ...unsigned })).status, 201);
  assert.deepEqual(received[0]?.provenance, unsigned);
  assert.equal((await postAsBot(bot, payload)).status, 201);
  assert.equal(received[1]?.provenance, undefined, "a plain bot review carries no provenance");

  let userAppended = false;
  const user = fixture({ append: async () => { userAppended = true; return { review: entry, replayed: false }; } });
  for (const field of Object.keys(signed)) {
    const res = await post(user, { ...payload, [field]: (signed as Record<string, unknown>)[field] });
    assert.equal(res.status, 403, field);
  }
  assert.equal(userAppended, false);
});

test("TASK-1615: findings are validated, BLOCKER needs REQUEST_CHANGES and a failure scenario, and reach the store in order", async () => {
  const received: ReviewInput[] = [];
  const app = fixture({ append: async (input) => { received.push(input); return { review: entry, replayed: false }; } });
  const blocker = { severity: "BLOCKER", title: "Lost update", detail: "Hold the lock", file: "a.ts", line: 3, failureScenario: "two writers -> one lost" };
  const nit = { severity: "NIT", title: "Name", detail: "Rename" };
  const ok = await post(app, { ...payload, findings: [blocker, nit] });
  assert.equal(ok.status, 201);
  assert.deepEqual(received[0]?.findings, [blocker, nit]);
  assert.equal((await post(app, { ...payload, findings: [] })).status, 201);
  assert.equal(received[1]?.findings, undefined, "an empty list is no findings");

  const invalid: Array<[unknown, string, RegExp]> = [
    [{ ...blocker }, "APPROVE", /only on REQUEST_CHANGES/],
    [{ ...blocker }, "APPROVE_WITH_CHANGES", /only on REQUEST_CHANGES/],
    [{ ...blocker }, "COMMENT", /only on REQUEST_CHANGES/],
    [{ ...blocker, failureScenario: undefined }, "REQUEST_CHANGES", /needs failureScenario/],
    [{ ...nit, severity: "MAJOR" }, "REQUEST_CHANGES", /severity/],
    [{ ...nit, title: "" }, "REQUEST_CHANGES", /title/],
    [{ ...nit, title: "t".repeat(201) }, "REQUEST_CHANGES", /title/],
    [{ ...nit, detail: "d".repeat(8001) }, "REQUEST_CHANGES", /detail/],
    [{ ...nit, line: 4 }, "REQUEST_CHANGES", /line needs file/],
    [{ ...nit, file: "a.ts", line: 0 }, "REQUEST_CHANGES", /line/],
    [{ ...nit, file: "a.ts", line: 1.5 }, "REQUEST_CHANGES", /line/],
    [{ ...nit, resolution: "FIXED" }, "REQUEST_CHANGES", /unknown field resolution/],
    ["blocker", "REQUEST_CHANGES", /must be an object/],
  ];
  for (const [finding, verdict, message] of invalid) {
    const res = await post(app, { ...payload, verdict, findings: [finding] });
    assert.equal(res.status, 400, JSON.stringify(finding));
    assert.match(((await res.json()) as { error: string }).error, message);
  }
  assert.equal((await post(app, { ...payload, findings: "none" })).status, 400);
  assert.equal((await post(app, { ...payload, findings: Array(41).fill(nit) })).status, 400);
  assert.equal((await post(app, { ...payload, verdict: "COMMENT", findings: [{ ...nit, severity: "QUESTION" }] })).status, 201);
  assert.equal(received.length, 3, "no invalid finding reached the store");
});
