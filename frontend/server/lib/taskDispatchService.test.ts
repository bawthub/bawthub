// In-process tests for TASK-702 dispatch orchestration.
//
// Exercises the real dispatchTaskToLlmBawt flow — session resolve, DISPATCH
// association write, chat/completions call, and task REVIEW/FAILED
// transition — against a transactional Prisma fake with injected fetch. Verifies:
//   • first dispatch mints a non-activating session and associates it
//   • repeated dispatch reuses the compatible session (no extra POST /v1/sessions)
//   • bot/user mismatch opens a distinct session per binding
//   • concurrent dispatch each acquires its own session
//   • failed completion leaves the DISPATCH association durably behind
//   • no active-session rotation ever occurs (activate=false is enforced)
//
// Run: node --experimental-test-module-mocks --import tsx --test server/lib/taskDispatchService.test.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { before, mock } from "node:test";
import { createTaskConversationTestDb } from "./taskConversationTestDb";

const prisma = createTaskConversationTestDb();
let dispatchTaskToLlmBawt: typeof import("./taskDispatchService").dispatchTaskToLlmBawt;
let upsertTaskAssociation: typeof import("./taskConversationStore").upsertTaskAssociation;
let TaskUpdateHandler: typeof import("./taskWrites/handler").TaskUpdateHandler;
let claims: typeof import("./taskWrites/claims");
const claimIds = new Map<string, string>();
/** The manual dispatch claim, as POST /tasks/:id/dispatch writes it. */
const claimTaskForDispatch = (id: string, botId: string, actor: { actorType: "user"; actorId: string }) =>
  TaskUpdateHandler.run(actor, async (ctx) => {
    await ctx.writeStatus(claims.dispatchClaim(id, botId));
    const { dispatchClaimId } = await ctx.tx.agentTask.findUniqueOrThrow({ where: { id }, select: { dispatchClaimId: true } });
    assert.ok(dispatchClaimId);
    await ctx.record({ type: "task.dispatched", taskId: id,
      meta: { botId, userId: actor.actorId, triggerMessageId: dispatchClaimId } });
    claimIds.set(id, dispatchClaimId);
    return dispatchClaimId;
  });

before(async () => {
  // The transactional fixture stamps rows from this fixed epoch.
  mock.method(Date, "now", () => 1700000005000);
  mock.module("./prisma", { namedExports: { prisma } });
  // The real task write handler runs; its post-commit publish must not reach a live llm-bawt.
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {} } });
  const service = await import("./taskDispatchService");
  // Mirror the route carrying its captured identity into every ordinary fixture
  // invocation. Explicit identities below exercise old attempts after reclaims.
  dispatchTaskToLlmBawt = (input) => service.dispatchTaskToLlmBawt({
    ...input, claimId: input.claimId ?? claimIds.get(input.taskId),
  });
  ({ upsertTaskAssociation } = await import("./taskConversationStore"));
  ({ TaskUpdateHandler, claims } = await import("./taskWrites/handler"));
});

interface RecordedRequest {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
}

interface StubbedFetchResult {
  fetchImpl: typeof fetch;
  requests: RecordedRequest[];
}

function stubFetch(
  handlers: Record<
    string,
    (req: RecordedRequest) => Response | Promise<Response>
  >,
): StubbedFetchResult {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const req: RecordedRequest = { url, method, body };
    requests.push(req);
    const path = new URL(url).pathname;
    // Unless a test answers it, the delivery route refuses as for a chat bot
    // (no durable agent turn), so the synchronous completion path runs.
    const handler = handlers[path] ?? handlers[url] ??
      (path === "/v1/inter-bot-deliveries" ? notDurable : undefined) ??
      (path === "/v1/prompts/agents.task_execution" ? executionTemplate : undefined);
    if (!handler) {
      throw new Error(`Unhandled stub fetch for ${method} ${url}`);
    }
    return handler(req);
  }) as typeof fetch;
  return { fetchImpl, requests };
}

function jsonBody(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// The registry body as served by llm-bawt (its packaged default when no row).
const EXECUTION_TEMPLATE = "{task_context}\n\nExecute the requested outcome.";
const executionTemplate = () => jsonBody({ body: EXECUTION_TEMPLATE });
const notDurable = () => jsonBody({ detail: { error: "target_not_durable", detail: "Target bot does not support durable agent delivery" } }, 422);

/** An accepted delivery row, as POST /v1/inter-bot-deliveries returns it. */
function acceptedDelivery(req: RecordedRequest, deliveryId = "delivery-test"): Response {
  return jsonBody({
    delivery_id: deliveryId, status: "QUEUED", success: true, queued: true,
    target_bot_id: req.body?.target_bot_id, user_message_id: req.body?.user_message_id,
    author: { entity_type: req.body?.author_entity_type, entity_id: req.body?.author_entity_id },
  }, 202);
}

async function createFixtureTask(label: string) {
  const token = randomUUID();
  const numericToken = BigInt(`0x${token.replaceAll("-", "")}`).toString();
  return prisma.agentTask.create({
    data: {
      shortId: `TASK-${numericToken}`,
      title: `TASK-702 dispatch-service ${label} ${token}`,
      description: "Fixture body for dispatch service tests.",
      status: "QUEUED",
    },
    select: { id: true, shortId: true, projectId: true },
  });
}

async function cleanupTask(taskId: string) {
  const sessions = await prisma.agentTaskSession.findMany({
    where: { taskId },
    select: { sessionId: true },
  });
  await prisma.agentTask.deleteMany({ where: { id: taskId } });
  await prisma.agentConversationIdentity.deleteMany({
    where: { sessionId: { in: sessions.map((s) => s.sessionId) } },
  });
  await prisma.botReplyNotification.deleteMany({
    where: { metadata: { path: ["taskId"], equals: taskId } },
  });
}

for (const scenario of ["unchanged", "same-bot", "aba", "cancel-reopen", "owner-only-aba", "user-response", "embedding-only", "position-only", "missing-claim", "blank-claim"] as const) {
  for (const failed of [false, true]) {
    test(`claim identity fences ${failed ? "failure" : "answer"}: ${scenario}`, async () => {
      const task = await createFixtureTask(`identity-${scenario}`);
      const actor = { actorType: "user" as const, actorId: "fixture-user" };
      const originalClaim = await claimTaskForDispatch(task.id, "bot-a", actor);
      const stub = stubFetch({
        "/v1/settings": () => jsonBody({ settings: [] }),
        "/v1/sessions": () => jsonBody({ session_id: randomUUID(), bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
        "/v1/chat/completions": async () => {
          if (scenario === "aba") await claimTaskForDispatch(task.id, "bot-b", actor);
          if (scenario === "cancel-reopen") {
            await TaskUpdateHandler.run(actor, (ctx) =>
              ctx.writeStatus({ taskId: task.id, data: { status: "CANCELLED", response: "user cancelled" } }));
            await TaskUpdateHandler.run(actor, (ctx) =>
              ctx.writeStatus({ taskId: task.id, data: { status: "QUEUED" } }));
          }
          if (["same-bot", "aba", "cancel-reopen"].includes(scenario)) {
            await claimTaskForDispatch(task.id, "bot-a", actor);
          }
          if (scenario === "owner-only-aba") {
            await TaskUpdateHandler.run(actor, (ctx) => ctx.patchTask({ taskId: task.id, fields: { agentBotId: "bot-b" } }));
            await TaskUpdateHandler.run(actor, (ctx) => ctx.patchTask({ taskId: task.id, fields: { agentBotId: "bot-a" } }));
          }
          if (scenario === "user-response") {
            await TaskUpdateHandler.run(actor, (ctx) =>
              ctx.writeStatus({ taskId: task.id, data: { status: "IN_PROGRESS", response: "keep user answer" } }));
          }
          if (scenario === "embedding-only") {
            // Emulate the raw embedding-maintenance writer: no lifecycle fields.
            await prisma.agentTask.update({ where: { id: task.id }, data: { embeddingTextHash: "refreshed", embeddingUpdatedAt: new Date() } });
          }
          if (scenario === "position-only") {
            await TaskUpdateHandler.run(actor, (ctx) => ctx.patchTask({ taskId: task.id, fields: {}, position: 3 }));
          }
          return failed ? jsonBody({ error: "old failure" }, 400)
            : jsonBody({ choices: [{ message: { content: "old answer" } }] });
        },
      });
      try {
        if (scenario === "missing-claim") claimIds.delete(task.id);
        await dispatchTaskToLlmBawt({
          taskId: task.id, botId: "bot-a", userId: "user-a",
          claimId: scenario === "missing-claim" ? undefined : scenario === "blank-claim" ? " " : originalClaim,
          fallbackOrigin: "http://origin", fetchImpl: stub.fetchImpl,
          resolveLlmUrlImpl: async () => "http://llm-bawt",
        });
        const current = await prisma.agentTask.findUniqueOrThrow({ where: { id: task.id } });
        if (["unchanged", "embedding-only", "position-only"].includes(scenario)) {
          assert.equal(current.status, failed ? "FAILED" : "REVIEW");
          assert.match(current.response ?? "", failed ? /old failure/ : /old answer/);
        } else {
          assert.equal(current.status, "IN_PROGRESS");
          assert.equal(current.agentBotId, "bot-a");
          assert.equal(current.response, scenario === "user-response" ? "keep user answer" : null);
        }
      } finally {
        claimIds.delete(task.id);
        await cleanupTask(task.id);
      }
    });
  }
}

test("scoped checks preserve exact instruction, task state and attribution without the execution template", async () => {
  const task = await createFixtureTask("read-only");
  const sessionId = randomUUID();
  const instruction = "READ-ONLY CHECK. Inspect prerequisites; report evidence, then stop. Do not implement.";
  let started = false;
  const stub = stubFetch({
    "/v1/settings": () => jsonBody({ settings: [] }),
    "/v1/sessions": () => jsonBody({ session_id: sessionId, bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
    "/v1/chat/completions": (req) => {
      assert.equal(started, true);
      const messages = req.body?.messages as Array<{ content: string }>;
      assert.ok(messages[0].content.startsWith(instruction));
      assert.doesNotMatch(messages[0].content, /Set task status|Please work on task|Per step/);
      assert.equal(req.body?.session_id, sessionId);
      return jsonBody({ choices: [{ message: { content: "Prerequisite not yet verified." } }] });
    },
  });
  try {
    const outcome = await dispatchTaskToLlmBawt({ taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin", scopedInstruction: instruction,
      onStarted: async (session) => { assert.equal(session, sessionId); started = true; }, fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt" });
    assert.equal(outcome.status, "finished");
    assert.equal(outcome.response, "Prerequisite not yet verified.");
    const unchanged = await prisma.agentTask.findUnique({ where: { id: task.id } });
    assert.equal(unchanged?.status, "QUEUED");
  } finally { await cleanupTask(task.id); }
});

test("denied scoped checks report failure without failing the underlying task", async () => {
  const task = await createFixtureTask("denied-check");
  const stub = stubFetch({
    "/v1/settings": () => jsonBody({ settings: [] }),
    "/v1/sessions": () => jsonBody({ session_id: randomUUID(), bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
    "/v1/chat/completions": () => jsonBody({ error: "approval denied" }, 403),
  });
  try {
    const outcome = await dispatchTaskToLlmBawt({ taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin", scopedInstruction: "READ-ONLY CHECK; stop after reporting.", fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt" });
    assert.equal(outcome.status, "failed");
    assert.match(outcome.reason ?? "", /403/);
    const unchanged = await prisma.agentTask.findUnique({ where: { id: task.id } });
    assert.equal(unchanged?.status, "QUEUED");
  } finally { await cleanupTask(task.id); }
});

test("first dispatch mints a non-activating session, associates DISPATCH, and marks REVIEW", async () => {
  const task = await createFixtureTask("first");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const mintedSession = randomUUID();

  const stub = stubFetch({
    "/v1/sessions": (req) => {
      assert.equal(req.method, "POST");
      assert.deepEqual(req.body, {
        bot_id: "bot-a",
        user: "user-a",
        activate: false,
      });
      return jsonBody({
        session_id: mintedSession,
        bot_id: "bot-a",
        user_id: "user-a",
        status: "archived",
        rotated: false,
      });
    },
    "/v1/chat/completions": (req) => {
      assert.equal(req.method, "POST");
      assert.equal(req.body?.bot_id, "bot-a");
      assert.equal(req.body?.user, "user-a");
      assert.equal(req.body?.stream, false);
      assert.equal(req.body?.session_id, mintedSession.toLowerCase());
      assert.match(
        String(req.body?.user_message_id ?? ""),
        /^[0-9a-f-]{36}$/i,
      );
      return jsonBody({
        choices: [{ message: { content: "All done." } }],
      });
    },
    "/v1/settings": () => jsonBody({ settings: [] }),
  });

  try {
    const outcome = await dispatchTaskToLlmBawt({
      taskId: task.id,
      botId: "bot-a",
      userId: "user-a",
      fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl,
      resolveLlmUrlImpl: async () => "http://llm-bawt",
    });

    assert.equal(outcome.status, "reviewed");
    assert.equal(outcome.sessionId, mintedSession.toLowerCase());
    assert.ok(outcome.triggerMessageId);

    const sessions = await prisma.agentTaskSession.findMany({
      where: { taskId: task.id },
      include: { turns: true },
    });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].sessionId, mintedSession.toLowerCase());
    assert.equal(sessions[0].source, "DISPATCH");
    assert.equal(sessions[0].isPrimary, true);
    assert.equal(sessions[0].turns.length, 1);
    assert.equal(
      sessions[0].turns[0].triggerMessageId,
      outcome.triggerMessageId!.toLowerCase(),
    );
    assert.equal(sessions[0].turns[0].source, "DISPATCH");

    const refreshed = await prisma.agentTask.findUnique({
      where: { id: task.id },
      select: { status: true, response: true },
    });
    assert.equal(refreshed?.status, "REVIEW");
    assert.equal(refreshed?.response, "All done.");

    const paths = stub.requests.map((r) => new URL(r.url).pathname).sort();
    assert.deepEqual(paths, [
      "/v1/chat/completions",
      "/v1/inter-bot-deliveries",
      "/v1/sessions",
      "/v1/settings",
    ]);
  } finally {
    await cleanupTask(task.id);
  }
});

test("agent dispatch is one durable delivery into the task thread, never a completion", async () => {
  const task = await createFixtureTask("queued");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const sessionId = randomUUID();
  let acceptedMessageId = "";
  let delivery: Record<string, unknown> | null = null;
  const stub = stubFetch({
    "/v1/settings": () => jsonBody({ settings: [] }),
    "/v1/sessions": () => jsonBody({ session_id: sessionId, bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
    "/v1/inter-bot-deliveries": (req) => {
      delivery = req.body;
      acceptedMessageId = String(req.body?.user_message_id);
      return acceptedDelivery(req);
    },
  });
  try {
    const outcome = await dispatchTaskToLlmBawt({
      taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt",
    });
    assert.equal(outcome.status, "queued");
    assert.equal(outcome.deliveryId, "delivery-test");
    assert.equal(outcome.triggerMessageId, acceptedMessageId);
    assert.ok(delivery);
    const body = delivery as Record<string, unknown>;
    assert.match(acceptedMessageId, /^[0-9a-f-]{36}$/i);
    assert.equal(body.target_bot_id, "bot-a");
    assert.equal(body.sender_bot_id, "bot-a");
    assert.equal(body.author_entity_type, "user");
    assert.equal(body.author_entity_id, "user-a");
    assert.equal(body.session_id, sessionId.toLowerCase());
    assert.equal(body.prefer_steer, false);
    assert.equal(body.session_policy, "continue");
    assert.equal(body.raw_message, true);
    assert.equal(body.augment_memory, false);
    assert.equal(body.task_id, task.shortId);
    assert.equal("idempotency_key" in body, false, "the pinned UUID is the default key");
    assert.equal("messages" in body, false, "instructions travel in the user turn, not role=system");
    const message = String(body.message);
    assert.ok(message.startsWith(`# ${task.shortId}: `), "the template renders the task context");
    assert.match(message, /Execute the requested outcome\.$/, "and nothing is appended after it");
    assert.doesNotMatch(message, /Please work on task|https?:\/\//);
    assert.equal(message.split("Fixture body for dispatch service tests.").length - 1, 1, "description sent once");
    assert.equal(stub.requests.some((r) => new URL(r.url).pathname === "/v1/chat/completions"), false);
    const current = await prisma.agentTask.findUnique({ where: { id: task.id } });
    assert.equal(current?.status, "IN_PROGRESS");
    const sessions = await prisma.agentTaskSession.findMany({ where: { taskId: task.id }, include: { turns: true } });
    assert.equal(sessions[0]?.sessionId, sessionId.toLowerCase());
    assert.equal(sessions[0]?.turns[0]?.triggerMessageId, acceptedMessageId);
  } finally { await cleanupTask(task.id); }
});

test("an acceptance not bound to this trigger, bot and user never settles a task", async () => {
  for (const tamper of [
    { user_message_id: randomUUID() }, { target_bot_id: "bot-b" },
    { author: { entity_type: "bot", entity_id: "user-a" } }, { success: false }, { delivery_id: "" },
  ]) {
    const task = await createFixtureTask("uncertain");
    await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
    let queued = false;
    const stub = stubFetch({
      "/v1/settings": () => jsonBody({ settings: [] }),
      "/v1/sessions": () => jsonBody({ session_id: randomUUID(), bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
      "/v1/inter-bot-deliveries": async (req) => jsonBody({ ...(await acceptedDelivery(req).json() as Record<string, unknown>), ...tamper }, 202),
    });
    try {
      const outcome = await dispatchTaskToLlmBawt({
        taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin",
        onQueued: async () => { queued = true; },
        fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt",
      });
      assert.equal(outcome.status, "uncertain", JSON.stringify(tamper));
      assert.equal(queued, false);
      const current = await prisma.agentTask.findUnique({ where: { id: task.id } });
      assert.equal(current?.status, "IN_PROGRESS");
    } finally { await cleanupTask(task.id); }
  }
});

test("delivery refusals: a definite 4xx fails the task, a conflict or 5xx stays uncertain", async () => {
  for (const [status, expected] of [[400, "FAILED"], [404, "FAILED"], [409, "IN_PROGRESS"], [503, "IN_PROGRESS"]] as const) {
    const task = await createFixtureTask(`refused-${status}`);
    await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
    const stub = stubFetch({
      "/v1/settings": () => jsonBody({ settings: [] }),
      "/v1/sessions": () => jsonBody({ session_id: randomUUID(), bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
      "/v1/inter-bot-deliveries": () => jsonBody({ detail: { error: "refused" } }, status),
    });
    try {
      const outcome = await dispatchTaskToLlmBawt({
        taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin",
        fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt",
      });
      assert.equal(outcome.status, expected === "FAILED" ? "failed" : "uncertain", String(status));
      assert.equal(stub.requests.some((r) => new URL(r.url).pathname === "/v1/chat/completions"), false);
      const current = await prisma.agentTask.findUnique({ where: { id: task.id } });
      assert.equal(current?.status, expected, String(status));
    } finally { await cleanupTask(task.id); }
  }
});

test("a chat bot's 202 completion is not an answer and never settles the task", async () => {
  const task = await createFixtureTask("chat-202");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const stub = stubFetch({
    "/v1/settings": () => jsonBody({ settings: [] }),
    "/v1/sessions": () => jsonBody({ session_id: randomUUID(), bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
    "/v1/chat/completions": () => jsonBody({ choices: [{ message: { content: "not a completion" } }] }, 202),
  });
  try {
    const outcome = await dispatchTaskToLlmBawt({
      taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt",
    });
    assert.equal(outcome.status, "uncertain");
    const current = await prisma.agentTask.findUnique({ where: { id: task.id } });
    assert.equal(current?.status, "IN_PROGRESS");
  } finally { await cleanupTask(task.id); }
});

test("lost completion HTTP response keeps claimed task uncertain and retains its trigger", async () => {
  const task = await createFixtureTask("lost-http-response");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const sessionId = randomUUID();
  let sentTrigger: string | undefined;
  const stub = stubFetch({
    "/v1/settings": () => jsonBody({ settings: [] }),
    "/v1/sessions": () => jsonBody({ session_id: sessionId, bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
    "/v1/chat/completions": (req) => {
      sentTrigger = String(req.body?.user_message_id);
      // The server may have committed its outbox row before this transport error.
      throw new Error("connection reset after acceptance");
    },
  });
  try {
    const outcome = await dispatchTaskToLlmBawt({
      taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt",
    });
    assert.equal(outcome.status, "uncertain");
    assert.equal(outcome.triggerMessageId, sentTrigger);
    assert.match(outcome.reason ?? "", /inspect the exact turn before retrying/);
    const current = await prisma.agentTask.findUnique({ where: { id: task.id } });
    assert.equal(current?.status, "IN_PROGRESS");
    const sessions = await prisma.agentTaskSession.findMany({ where: { taskId: task.id }, include: { turns: true } });
    assert.equal(sessions[0]?.turns[0]?.triggerMessageId, sentTrigger);
  } finally { await cleanupTask(task.id); }
});

test("empty successful response cannot fabricate task REVIEW", async () => {
  const task = await createFixtureTask("empty-success");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const stub = stubFetch({
    "/v1/settings": () => jsonBody({ settings: [] }),
    "/v1/sessions": () => jsonBody({ session_id: randomUUID(), bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
    "/v1/chat/completions": () => jsonBody({ choices: [{ message: { content: "" } }] }),
  });
  try {
    const outcome = await dispatchTaskToLlmBawt({
      taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt",
    });
    assert.equal(outcome.status, "uncertain");
    const current = await prisma.agentTask.findUnique({ where: { id: task.id } });
    assert.equal(current?.status, "IN_PROGRESS");
  } finally { await cleanupTask(task.id); }
});

test("malformed success body cannot fail a possibly executed task", async () => {
  const task = await createFixtureTask("malformed-success");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const stub = stubFetch({
    "/v1/settings": () => jsonBody({ settings: [] }),
    "/v1/sessions": () => jsonBody({ session_id: randomUUID(), bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
    "/v1/chat/completions": () => new Response("not JSON", { status: 200 }),
  });
  try {
    const outcome = await dispatchTaskToLlmBawt({
      taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt",
    });
    assert.equal(outcome.status, "uncertain");
    assert.ok(outcome.triggerMessageId);
    const current = await prisma.agentTask.findUnique({ where: { id: task.id } });
    assert.equal(current?.status, "IN_PROGRESS");
  } finally { await cleanupTask(task.id); }
});

test("upstream 502 after completion POST leaves claimed task uncertain", async () => {
  const task = await createFixtureTask("bad-gateway-after-accept");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const stub = stubFetch({
    "/v1/settings": () => jsonBody({ settings: [] }),
    "/v1/sessions": () => jsonBody({ session_id: randomUUID(), bot_id: "bot-a", user_id: "user-a", status: "archived", rotated: false }),
    "/v1/chat/completions": () => new Response("bad gateway", { status: 502 }),
  });
  try {
    const outcome = await dispatchTaskToLlmBawt({
      taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt",
    });
    assert.equal(outcome.status, "uncertain");
    assert.ok(outcome.triggerMessageId);
    const current = await prisma.agentTask.findUnique({ where: { id: task.id } });
    assert.equal(current?.status, "IN_PROGRESS");
  } finally { await cleanupTask(task.id); }
});

test("repeated dispatch reuses the compatible session and never calls /v1/sessions", async () => {
  const task = await createFixtureTask("repeat");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const existingSession = randomUUID();
  await upsertTaskAssociation({
    taskRef: task.id,
    sessionId: existingSession,
    botId: "bot-a",
    userId: "user-a",
    source: "DISPATCH",
  });

  const stub = stubFetch({
    "/v1/chat/completions": (req) => {
      assert.equal(req.body?.session_id, existingSession.toLowerCase());
      return jsonBody({
        choices: [{ message: { content: "Second pass done." } }],
      });
    },
    "/v1/settings": () => jsonBody({ settings: [] }),
  });

  try {
    const outcome = await dispatchTaskToLlmBawt({
      taskId: task.id,
      botId: "bot-a",
      userId: "user-a",
      fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl,
      resolveLlmUrlImpl: async () => "http://llm-bawt",
    });

    assert.equal(outcome.status, "reviewed");
    assert.equal(outcome.sessionId, existingSession.toLowerCase());

    const sessionPosts = stub.requests.filter(
      (r) => new URL(r.url).pathname === "/v1/sessions" && r.method === "POST",
    );
    assert.equal(sessionPosts.length, 0);

    const linkedSessions = await prisma.agentTaskSession.findMany({
      where: { taskId: task.id },
    });
    assert.equal(linkedSessions.length, 1);
    assert.equal(linkedSessions[0].sessionId, existingSession.toLowerCase());
    const turnCount = await prisma.agentTaskTurn.count({
      where: { taskSessionId: linkedSessions[0].id },
    });
    // First association created no turn; this dispatch added one.
    assert.equal(turnCount, 1);
  } finally {
    await cleanupTask(task.id);
  }
});

test("dispatching to a different (bot,user) opens a distinct session (no primary rotation)", async () => {
  const task = await createFixtureTask("mismatch");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const primarySession = randomUUID();
  await upsertTaskAssociation({
    taskRef: task.id,
    sessionId: primarySession,
    botId: "bot-a",
    userId: "user-a",
    source: "DISPATCH",
    makePrimary: true,
  });

  const secondBotSession = randomUUID();
  await claimTaskForDispatch(task.id, "bot-b", { actorType: "user", actorId: "u2" });
  const stub = stubFetch({
    "/v1/sessions": () =>
      jsonBody({
        session_id: secondBotSession,
        bot_id: "bot-b",
        user_id: "user-b",
        status: "archived",
        rotated: false,
      }),
    "/v1/chat/completions": (req) => {
      assert.equal(req.body?.session_id, secondBotSession.toLowerCase());
      return jsonBody({ choices: [{ message: { content: "Other bot done." } }] });
    },
    "/v1/settings": () => jsonBody({ settings: [] }),
  });

  try {
    const outcome = await dispatchTaskToLlmBawt({
      taskId: task.id,
      botId: "bot-b",
      userId: "user-b",
      fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl,
      resolveLlmUrlImpl: async () => "http://llm-bawt",
    });

    assert.equal(outcome.status, "reviewed");
    assert.equal(outcome.sessionId, secondBotSession.toLowerCase());

    const sessions = await prisma.agentTaskSession.findMany({
      where: { taskId: task.id },
      orderBy: { linkedAt: "asc" },
    });
    assert.equal(sessions.length, 2);
    const [first, second] = sessions;
    assert.equal(first.sessionId, primarySession.toLowerCase());
    assert.equal(first.isPrimary, true, "primary must NOT be re-elected on mismatch");
    assert.equal(second.sessionId, secondBotSession.toLowerCase());
    assert.equal(second.botId, "bot-b");
    assert.equal(second.isPrimary, false);
  } finally {
    await cleanupTask(task.id);
  }
});

test("concurrent dispatches acquire distinct sessions but only the claimed bot may submit", async () => {
  const task = await createFixtureTask("concurrent");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });

  const sessionByBot: Record<string, string> = {
    "bot-a": randomUUID(),
    "bot-b": randomUUID(),
  };
  const stub = stubFetch({
    "/v1/sessions": (req) => {
      const botId = String(req.body?.bot_id);
      return jsonBody({
        session_id: sessionByBot[botId],
        bot_id: botId,
        user_id: String(req.body?.user),
        status: "archived",
        rotated: false,
      });
    },
    "/v1/chat/completions": (req) => {
      const botId = String(req.body?.bot_id);
      assert.equal(req.body?.session_id, sessionByBot[botId].toLowerCase());
      return jsonBody({
        choices: [{ message: { content: `${botId} finished.` } }],
      });
    },
    "/v1/settings": () => jsonBody({ settings: [] }),
  });

  try {
    const [outcomeA, outcomeB] = await Promise.all([
      dispatchTaskToLlmBawt({
        taskId: task.id,
        botId: "bot-a",
        userId: "user-a",
        fallbackOrigin: "http://origin",
        fetchImpl: stub.fetchImpl,
        resolveLlmUrlImpl: async () => "http://llm-bawt",
      }),
      dispatchTaskToLlmBawt({
        taskId: task.id,
        botId: "bot-b",
        userId: "user-b",
        fallbackOrigin: "http://origin",
        fetchImpl: stub.fetchImpl,
        resolveLlmUrlImpl: async () => "http://llm-bawt",
      }),
    ]);

    assert.equal(outcomeA.status, "reviewed");
    assert.equal(outcomeB.status, "failed");
    assert.match(outcomeB.reason ?? "", /expired or moved on/);
    assert.equal(stub.requests.filter((r) => r.method === "POST" &&
      ["/v1/inter-bot-deliveries", "/v1/chat/completions"].includes(new URL(r.url).pathname) &&
      (r.body?.target_bot_id === "bot-b" || r.body?.bot_id === "bot-b")).length, 0);
    assert.equal(outcomeA.sessionId, sessionByBot["bot-a"].toLowerCase());
    assert.equal(outcomeB.sessionId, sessionByBot["bot-b"].toLowerCase());

    const linked = await prisma.agentTaskSession.findMany({
      where: { taskId: task.id },
      orderBy: { linkedAt: "asc" },
    });
    assert.equal(linked.length, 2);
    const primaries = linked.filter((row) => row.isPrimary);
    assert.equal(
      primaries.length, 1,
      "the partial unique index must still enforce a single primary",
    );
  } finally {
    await cleanupTask(task.id);
  }
});

test("a definitively rejected completion leaves the DISPATCH association durably behind", async () => {
  const task = await createFixtureTask("fail");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const mintedSession = randomUUID();

  const stub = stubFetch({
    "/v1/sessions": () =>
      jsonBody({
        session_id: mintedSession,
        bot_id: "bot-a",
        user_id: "user-a",
        status: "archived",
        rotated: false,
      }),
    "/v1/chat/completions": () =>
      new Response("invalid request", { status: 400 }),
    "/v1/settings": () => jsonBody({ settings: [] }),
  });

  try {
    const outcome = await dispatchTaskToLlmBawt({
      taskId: task.id,
      botId: "bot-a",
      userId: "user-a",
      fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl,
      resolveLlmUrlImpl: async () => "http://llm-bawt",
    });

    assert.equal(outcome.status, "failed");
    assert.equal(outcome.sessionId, mintedSession.toLowerCase());
    assert.ok(outcome.triggerMessageId);
    assert.match(outcome.reason ?? "", /llm-bawt error \(400\)/);

    // The whole point of persisting association BEFORE the request is that a
    // downstream failure still leaves a durable pointer from the task to the
    // conversation it authored — recon/replay can find and reuse it.
    const sessions = await prisma.agentTaskSession.findMany({
      where: { taskId: task.id },
      include: { turns: true },
    });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].sessionId, mintedSession.toLowerCase());
    assert.equal(sessions[0].turns.length, 1);
    assert.equal(
      sessions[0].turns[0].triggerMessageId,
      outcome.triggerMessageId!.toLowerCase(),
    );

    const failed = await prisma.agentTask.findUnique({
      where: { id: task.id },
      select: { status: true, response: true },
    });
    assert.equal(failed?.status, "FAILED");
    assert.match(failed?.response ?? "", /llm-bawt error \(400\)/);
  } finally {
    await cleanupTask(task.id);
  }
});

test("dispatch never asks llm-bawt for an activating session (activate=false always sent)", async () => {
  const task = await createFixtureTask("no-rotation");
  await claimTaskForDispatch(task.id, "bot-a", { actorType: "user", actorId: "u1" });
  const mintedSession = randomUUID();

  let sawActivateFlag: unknown;
  const stub = stubFetch({
    "/v1/sessions": (req) => {
      sawActivateFlag = req.body?.activate;
      return jsonBody({
        session_id: mintedSession,
        bot_id: "bot-a",
        user_id: "user-a",
        status: "archived",
        rotated: false,
      });
    },
    "/v1/chat/completions": () =>
      jsonBody({ choices: [{ message: { content: "done" } }] }),
    "/v1/settings": () => jsonBody({ settings: [] }),
  });

  try {
    await dispatchTaskToLlmBawt({
      taskId: task.id,
      botId: "bot-a",
      userId: "user-a",
      fallbackOrigin: "http://origin",
      fetchImpl: stub.fetchImpl,
      resolveLlmUrlImpl: async () => "http://llm-bawt",
    });
    assert.equal(
      sawActivateFlag, false,
      "dispatch must never request an activating session (would rotate the user's live thread)",
    );
  } finally {
    await cleanupTask(task.id);
  }
});

test("continuation delivers into the owner's latest task conversation without opening a session", async () => {
  const task = await createFixtureTask("continue");
  const primary = randomUUID();
  const latest = randomUUID();
  await upsertTaskAssociation({ taskRef: task.id, sessionId: primary, botId: "bot-a", userId: "user-a", source: "DISPATCH", makePrimary: true });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await upsertTaskAssociation({ taskRef: task.id, sessionId: latest, botId: "bot-a", userId: "user-a", source: "AGENT" });
  const stub = stubFetch({
    "/v1/settings": () => jsonBody({ settings: [] }),
    "/v1/inter-bot-deliveries": (req) => {
      assert.equal(req.body?.session_id, latest.toLowerCase());
      assert.equal(req.body?.prefer_steer, false, "a busy owner finishes its turn first; never a second concurrent turn");
      assert.ok(String(req.body?.message).startsWith("CONTINUE IN-FLIGHT WORK"));
      return acceptedDelivery(req);
    },
  });
  try {
    const outcome = await dispatchTaskToLlmBawt({ taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin",
      scopedInstruction: "CONTINUE IN-FLIGHT WORK. Next step only.", continueConversation: true,
      fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt" });
    assert.equal(outcome.status, "queued");
    assert.equal(outcome.sessionId, latest.toLowerCase());
    assert.equal(stub.requests.some((req) => new URL(req.url).pathname === "/v1/sessions"), false);
    const unchanged = await prisma.agentTask.findUnique({ where: { id: task.id } });
    assert.equal(unchanged?.status, "QUEUED", "continuation never touches lifecycle");
  } finally { await cleanupTask(task.id); }
});

test("continuation with no task conversation fails without delivering or failing the task", async () => {
  const task = await createFixtureTask("continue-none");
  const stub = stubFetch({ "/v1/settings": () => jsonBody({ settings: [] }) });
  try {
    const outcome = await dispatchTaskToLlmBawt({ taskId: task.id, botId: "bot-a", userId: "user-a", fallbackOrigin: "http://origin",
      scopedInstruction: "CONTINUE IN-FLIGHT WORK.", continueConversation: true,
      fetchImpl: stub.fetchImpl, resolveLlmUrlImpl: async () => "http://llm-bawt" });
    assert.equal(outcome.status, "failed");
    assert.match(outcome.reason ?? "", /NO_TASK_CONVERSATION/);
    assert.deepEqual(stub.requests.map((req) => new URL(req.url).pathname).filter((path) => path !== "/v1/settings"), []);
    const unchanged = await prisma.agentTask.findUnique({ where: { id: task.id } });
    assert.equal(unchanged?.status, "QUEUED");
  } finally { await cleanupTask(task.id); }
});
