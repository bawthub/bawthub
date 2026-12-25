// TASK-1615 slice 2: the signed-review trust boundary at the HTTP layer.
// The store rules themselves run on real PostgreSQL in taskReviewRecheck.pg.test.ts.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { createServiceAuth } from "../middleware/serviceAuth";
import { createInternalTaskReviewRoutes, createTaskReviewRoutes } from "./task-reviews";
import { taskConversationPublicDenialRoutes } from "./task-conversations";
import { checkResolutionShape, ReviewRuleError, type RecheckInput, type ResolveFindingInput } from "../lib/taskReviewRecheck";
import type { ReviewInput, ReviewWriteOptions } from "../lib/taskReviewStore";

const TOKEN = "t".repeat(40);
const saved = { token: process.env.BAWTHUB_SERVICE_TOKEN, file: process.env.BAWTHUB_SERVICE_TOKEN_FILE };
before(() => {
  delete process.env.BAWTHUB_SERVICE_TOKEN_FILE;
  process.env.BAWTHUB_SERVICE_TOKEN = TOKEN;
});
after(() => {
  if (saved.token === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN; else process.env.BAWTHUB_SERVICE_TOKEN = saved.token;
  if (saved.file !== undefined) process.env.BAWTHUB_SERVICE_TOKEN_FILE = saved.file;
});

const task = { id: "task-1", projectId: null };
const review = { id: "review-2", findings: [] };
const signed = { provenance: "signed_turn", reviewerModel: "gpt-6-sol", reviewerProvider: "openai" };
const plain = { stage: "IMPLEMENTATION", verdict: "REQUEST_CHANGES", body: "Two Blockers", idempotencyKey: "codex:r1" };

interface Calls {
  append: Array<{ actor: unknown; input: ReviewInput; options?: ReviewWriteOptions }>;
  recheck: Array<{ actor: unknown; r1: string; input: RecheckInput }>;
  resolve: Array<{ actor: unknown; reviewId: string; findingId: string; input: ResolveFindingInput }>;
  announced: string[];
}

function internalApp(options: { sessions?: boolean; recheckError?: ReviewRuleError; replayed?: boolean } = {}) {
  const calls: Calls = { append: [], recheck: [], resolve: [], announced: [] };
  const app = new Hono();
  // The production internal listener: the global middleware only with sessions on.
  if (options.sessions) app.use("*", createServiceAuth({ sessions: true, requireToken: true }));
  app.route("/", createInternalTaskReviewRoutes({
    getTask: async (ref) => ref === "TASK-1" ? task : null,
    append: async (_task, actor, input, writeOptions) => {
      calls.append.push({ actor, input, options: writeOptions });
      return { review: review as never, replayed: options.replayed ?? false };
    },
    recheck: async (_task, actor, r1, input) => {
      if (options.recheckError) throw options.recheckError;
      calls.recheck.push({ actor, r1, input });
      return { review: review as never, resolved: [], replayed: options.replayed ?? false };
    },
    resolve: async (_task, actor, reviewId, findingId, input) => {
      calls.resolve.push({ actor, reviewId, findingId, input });
      return { finding: { id: findingId } as never, replayed: options.replayed ?? false };
    },
    announce: async (taskId) => { calls.announced.push(taskId); },
  }));
  return { app, calls };
}

function send(app: Hono, path: string, body: unknown, token: string | null = TOKEN) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
}

const PATHS = [
  "/internal/tasks/TASK-1/reviews",
  "/internal/tasks/TASK-1/reviews/review-1/recheck",
  "/internal/tasks/TASK-1/reviews/review-1/findings/finding-1/resolve",
];

test("every internal review route needs the service bearer, with sessions off and on", async () => {
  for (const sessions of [false, true]) {
    const { app, calls } = internalApp({ sessions });
    for (const path of PATHS) {
      for (const token of [null, "wrong-token-".padEnd(40, "x")]) {
        const res = await send(app, path, { actorBotId: "codex", ...plain, ...signed, resolution: "WITHDRAWN" }, token);
        assert.equal(res.status, 401, `${path} sessions=${sessions} token=${token ? "wrong" : "none"}`);
      }
    }
    assert.deepEqual(calls, { append: [], recheck: [], resolve: [], announced: [] });
  }
});

test("the internal plain route stores a signed review with the INTERNAL_SIGNED marker", async () => {
  const { app, calls } = internalApp();
  const res = await send(app, PATHS[0], { actorBotId: "codex", ...plain, ...signed });
  assert.equal(res.status, 201);
  assert.deepEqual(calls.append[0].actor, { actorType: "bot", actorId: "codex" });
  assert.deepEqual(calls.append[0].options, { signedVia: "INTERNAL_SIGNED" });
  assert.equal(calls.append[0].input.provenance?.provenance, "signed_turn");
  assert.equal("actorBotId" in calls.append[0].input, false);

  // Unsigned, missing actor, recheck fields, or a caller-named marker: refused.
  assert.equal((await send(app, PATHS[0], { actorBotId: "codex", ...plain })).status, 403);
  assert.equal((await send(app, PATHS[0], { actorBotId: "codex", ...plain, provenance: "unsigned" })).status, 403);
  assert.equal((await send(app, PATHS[0], { ...plain, ...signed })).status, 400);
  assert.equal((await send(app, PATHS[0], { actorBotId: "bad bot", ...plain, ...signed })).status, 400);
  for (const field of ["signedVia", "round", "rechecksReviewId", "resolutions"]) {
    assert.equal((await send(app, PATHS[0], { actorBotId: "codex", ...plain, ...signed, [field]: 1 })).status, 400, field);
  }
  assert.equal((await send(app, "/internal/tasks/TASK-404/reviews", { actorBotId: "codex", ...plain, ...signed })).status, 404);
  assert.equal(calls.append.length, 1);
});

test("the recheck route maps the body, needs a key, and returns rule errors with their code", async () => {
  const { app, calls } = internalApp();
  const body = {
    actorBotId: "codex", ...plain, verdict: "APPROVE", idempotencyKey: "codex:r2", ...signed,
    resolutions: [{ findingId: "f1", resolution: "FIXED", revision: "abc1234" }, { findingId: "f2", resolution: "WITHDRAWN", note: "wrong" }],
  };
  const res = await send(app, PATHS[1], body);
  assert.equal(res.status, 201);
  assert.equal(calls.recheck[0].r1, "review-1");
  assert.deepEqual(calls.recheck[0].input.resolutions, body.resolutions);
  assert.deepEqual(calls.recheck[0].actor, { actorType: "bot", actorId: "codex" });
  assert.equal("actorBotId" in calls.recheck[0].input, false);
  assert.equal(calls.recheck[0].input.idempotencyKey, "codex:r2");

  const { idempotencyKey: _key, ...noKey } = body;
  assert.equal((await send(app, PATHS[1], noKey)).status, 400);
  for (const bad of [
    [{ findingId: "f1", resolution: "OPEN" }],
    [{ findingId: "f1", resolution: "FIXED", sha: "abc1234" }],
    [{ resolution: "FIXED", revision: "abc1234" }],
    "f1",
  ]) {
    assert.equal((await send(app, PATHS[1], { ...body, resolutions: bad })).status, 400, JSON.stringify(bad));
  }

  const failing = internalApp({ recheckError: new ReviewRuleError(400, "blockers_unresolved", "missing", { findingIds: ["f2"] }) });
  const refused = await send(failing.app, PATHS[1], body);
  assert.equal(refused.status, 400);
  assert.deepEqual(await refused.json(), { error: "missing", code: "blockers_unresolved", details: { findingIds: ["f2"] } });
});

test("a signed COMMENT recheck forwards bounded deferrals separately from resolutions", async () => {
  const { app, calls } = internalApp();
  const deferrals = [{ findingId: "f1", task: "TASK-2", scopeStep: "scope-step-1" }];
  const body = { actorBotId: "codex", ...plain, ...signed, verdict: "COMMENT", deferrals };
  const response = await send(app, PATHS[1], body);
  assert.equal(response.status, 201);
  assert.deepEqual((calls.recheck[0].input as RecheckInput & { deferrals: unknown }).deferrals, deferrals);
  for (const bad of [
    "f1", [{}], [{ ...deferrals[0], scopeStep: "" }],
    [{ ...deferrals[0], actorBotId: "coordinator" }], Array.from({ length: 41 }, () => deferrals[0]),
  ]) {
    assert.equal((await send(app, PATHS[1], { ...body, deferrals: bad })).status, 400);
  }
  assert.equal((await send(app, PATHS[0], { ...body, verdict: "REQUEST_CHANGES" })).status, 400);
  const pub = publicApp();
  const refused = await pub.app.request("/api/tasks/tasks/TASK-1/reviews", {
    method: "POST", headers: { "content-type": "application/json", "x-agent-bot-id": "codex" },
    body: JSON.stringify({ ...plain, deferrals }),
  });
  assert.equal(refused.status, 403);
  assert.equal(pub.appended(), 0);
});

test("DESIGN FIXED note-only evidence is valid, but IMPLEMENTATION remains revision-only", () => {
  const fix = { findingId: "f1", resolution: "FIXED" as const, note: "Updated the design review on the task." };
  assert.doesNotThrow(() => checkResolutionShape(fix, "resolutions[0]", "DESIGN"));
  for (const bad of [{ ...fix, note: "  " }, { ...fix, note: "x".repeat(2001) }, { ...fix, note: undefined }]) {
    assert.throws(() => checkResolutionShape(bad, "resolutions[0]", "DESIGN"), (error: unknown) =>
      error instanceof ReviewRuleError && error.code === "invalid_resolution");
  }
  assert.throws(() => checkResolutionShape(fix, "resolutions[0]", "IMPLEMENTATION"), (error: unknown) =>
    error instanceof ReviewRuleError && error.code === "invalid_resolution");
  assert.doesNotThrow(() => checkResolutionShape({ ...fix, revision: "ABC1234" }, "resolutions[0]", "IMPLEMENTATION"));
});

test("catalog refs pass through signed recheck and direct routes, malformed refs return 400", async () => {
  const { app, calls } = internalApp();
  const hash = "AB".repeat(32);
  const ref = `ops-catalog:Bawthub.Foo_bar-1@v3#sha256:${hash}`;
  const canonical = `ops-catalog:Bawthub.Foo_bar-1@v3#sha256:${hash.toLowerCase()}`;
  const r2 = { actorBotId: "codex", ...plain, ...signed, targetRevision: ref, resolutions: [{ findingId: "f1", resolution: "FIXED", revision: ref }] };
  assert.equal((await send(app, PATHS[1], r2)).status, 201);
  assert.equal(calls.recheck[0].input.targetRevision, canonical);
  assert.equal(calls.recheck[0].input.resolutions[0].revision, canonical);
  assert.equal((await send(app, PATHS[2], { actorBotId: "byte", ...signed, resolution: "FIXED", revision: ref })).status, 201);
  assert.equal(calls.resolve[0].input.revision, canonical);
  for (const bad of ["git:abc1234", `other:Bawthub.Foo@v3#sha256:${hash}`, `ops-catalog:foo@v0#sha256:${hash}`, `ops-catalog:${"X".repeat(129)}@v2#sha256:${hash}`]) {
    const refused = await send(app, PATHS[1], { ...r2, resolutions: [{ findingId: "f1", resolution: "FIXED", revision: bad }] });
    assert.equal(refused.status, 400, bad);
    assert.equal((await refused.json() as { code: string }).code, "invalid_resolution");
    assert.equal((await send(app, PATHS[2], { actorBotId: "byte", ...signed, resolution: "FIXED", revision: bad })).status, 400, bad);
  }
  assert.equal((await send(app, PATHS[0], { actorBotId: "codex", ...plain, ...signed, targetRevision: ref })).status, 201);
  assert.equal(calls.append[0].input.targetRevision, canonical);
  assert.equal((await send(app, PATHS[0], { actorBotId: "codex", ...plain, ...signed, targetRevision: `ops-catalog:foo@v0#sha256:${hash}` })).status, 400);
  assert.equal((await send(app, PATHS[0], { actorBotId: "codex", ...plain, ...signed, targetRevision: `OPS-Catalog:foo@v3#sha256:${hash}` })).status, 400);
  assert.equal(calls.append.length, 1);
  assert.equal(calls.recheck.length, 1);
  assert.equal(calls.resolve.length, 1);
});

test("the resolve route passes provenance to the store and refuses unknown fields", async () => {
  const { app, calls } = internalApp();
  const res = await send(app, PATHS[2], { actorBotId: "byte", resolution: "FIXED", revision: "abc1234", ...signed });
  assert.equal(res.status, 201);
  assert.equal(calls.resolve[0].findingId, "finding-1");
  assert.equal(calls.resolve[0].input.provenance?.provenance, "signed_turn");
  assert.equal((await send(app, PATHS[2], { actorBotId: "byte", resolution: "FIXED", revision: "abc1234", findingId: "x" })).status, 400);
  assert.equal((await send(app, PATHS[2], { actorBotId: "byte", resolution: "MAYBE" })).status, 400);
});

function publicApp() {
  let appended = 0;
  const app = new Hono<AppEnv>();
  app.route("/", taskConversationPublicDenialRoutes);
  // Sessions off, no proxy user: the bot header attributes the request.
  app.use("/api/*", createServiceAuth({ sessions: false }));
  app.route("/", createTaskReviewRoutes({
    getTask: async () => task,
    list: async () => ({ reviews: [], total: 0, nextCursor: null }),
    append: async () => { appended += 1; return { review: review as never, replayed: false }; },
    announce: async () => {},
  }));
  return { app, appended: () => appended };
}

test("the public POST refuses recheck fields and signed provenance, and never reaches the internal routes", async () => {
  const { app, appended } = publicApp();
  const bot = (body: unknown) => app.request("/api/tasks/tasks/TASK-1/reviews", {
    method: "POST", headers: { "content-type": "application/json", "x-agent-bot-id": "codex" }, body: JSON.stringify(body),
  });
  for (const field of ["rechecksReviewId", "resolutions", "round", "signedVia"]) {
    const res = await bot({ ...plain, [field]: field === "resolutions" ? [] : "x" });
    assert.equal(res.status, 403, field);
    assert.equal((await res.json() as { code: string }).code, "recheck_internal_only");
  }
  const signedRes = await bot({ ...plain, ...signed });
  assert.equal(signedRes.status, 403);
  assert.equal((await signedRes.json() as { code: string }).code, "signed_review_internal_only");
  assert.equal(appended(), 0);
  assert.equal((await bot({ ...plain, provenance: "unsigned" })).status, 201, "an unsigned bot review still posts publicly");

  for (const path of PATHS) {
    assert.equal((await send(app as unknown as Hono, path, { actorBotId: "codex", ...plain, ...signed })).status, 404, path);
  }
  assert.equal(appended(), 1);
});

// Moved from task-reviews.test.ts (TASK-1249): signed provenance now arrives
// only on the internal route, so its validation is pinned here.
test("TASK-1249: provenance values are validated and crossProvider must be the proved comparison", async () => {
  const { app, calls } = internalApp();
  const full = {
    reviewerModel: "model-r@path-r", reviewerProvider: "vendor-r", requesterBotId: "author-bot",
    requesterModel: "model-a@path-a", authorModel: "model-a@path-a", authorProvider: "vendor-a",
    crossProvider: true, provenance: "signed_turn", provenanceNotes: ["requester_unresolved:none"],
  };
  const invalid: Array<Record<string, unknown>> = [
    { provenance: "trusted" },
    { reviewerModel: "" },
    { reviewerModel: "m".repeat(201) },
    { provenanceNotes: "requester_unresolved:none" },
    { provenanceNotes: Array(9).fill("n") },
    { crossProvider: "yes" },
    { crossProvider: false },
    { crossProvider: true, provenance: "unsigned" },
    { crossProvider: true, authorProvider: null },
    { crossProvider: true, authorProvider: "vendor-r" },
  ];
  for (const change of invalid) {
    assert.equal((await send(app, PATHS[0], { actorBotId: "codex", ...plain, ...full, ...change })).status, 400, JSON.stringify(change));
  }
  assert.equal((await send(app, PATHS[0], { actorBotId: "codex", ...plain, ...full })).status, 201);
  assert.deepEqual(calls.append[0].input.provenance, full);
  assert.equal((await send(app, PATHS[0], { actorBotId: "codex", ...plain, ...full, idempotencyKey: "k2", crossProvider: false, authorProvider: "vendor-r" })).status, 201);
});

test("every new review, recheck and resolution tells open cards; a replay doesn't", async () => {
  const bodies = [
    { ...plain, ...signed, actorBotId: "codex" },
    { ...plain, ...signed, verdict: "APPROVE", actorBotId: "codex", resolutions: [] },
    { ...signed, actorBotId: "byte", resolution: "FIXED", revision: "abc1234" },
  ];
  for (const [replayed, status, expected] of [[false, 201, ["task-1", "task-1", "task-1"]], [true, 200, []]] as const) {
    const { app, calls } = internalApp({ replayed });
    for (const [i, body] of bodies.entries()) assert.equal((await send(app, PATHS[i], body)).status, status, PATHS[i]);
    assert.deepEqual(calls.announced, expected);
  }
});
