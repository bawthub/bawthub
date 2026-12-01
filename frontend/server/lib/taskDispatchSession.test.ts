// TASK-702 dispatch session resolution against an in-process transactional
// Prisma boundary and an injected llm-bawt fetch.
// Run: node --experimental-test-module-mocks --import tsx --test server/lib/taskDispatchSession.test.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { before, mock } from "node:test";
import { createTaskConversationTestDb } from "./taskConversationTestDb";

const prisma = createTaskConversationTestDb();
let session: typeof import("./taskDispatchSession");
let createNonActivatingSession: typeof session.createNonActivatingSession;
let findReusableTaskSession: typeof session.findReusableTaskSession;
let findContinuationSession: typeof session.findContinuationSession;
let resolveTaskDispatchSession: typeof session.resolveTaskDispatchSession;
let TaskDispatchSessionError: typeof session.TaskDispatchSessionError;
let upsertTaskAssociation: typeof import("./taskConversationStore").upsertTaskAssociation;

before(async () => {
  mock.module("./prisma", { namedExports: { prisma } });
  session = await import("./taskDispatchSession");
  ({ createNonActivatingSession, findReusableTaskSession, findContinuationSession, resolveTaskDispatchSession,
    TaskDispatchSessionError } = session);
  ({ upsertTaskAssociation } = await import("./taskConversationStore"));
});

async function createFixtureTask(label: string) {
  const token = randomUUID();
  const numericToken = BigInt(`0x${token.replaceAll("-", "")}`).toString();
  return prisma.agentTask.create({
    data: {
      shortId: `TASK-${numericToken}`,
      title: `TASK-702 dispatch-session ${label} ${token}`,
    },
    select: { id: true, shortId: true },
  });
}

async function deleteFixtureTasks(...taskIds: string[]) {
  const sessions = await prisma.agentTaskSession.findMany({
    where: { taskId: { in: taskIds } },
    select: { sessionId: true },
  });
  await prisma.agentTask.deleteMany({ where: { id: { in: taskIds } } });
  await prisma.agentConversationIdentity.deleteMany({
    where: { sessionId: { in: sessions.map((session) => session.sessionId) } },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("findReusableTaskSession returns nothing when the task has no linked sessions", async () => {
  const task = await createFixtureTask("empty");
  try {
    const found = await findReusableTaskSession(task.id, "bot-a", "user-a");
    assert.equal(found, null);
  } finally {
    await deleteFixtureTasks(task.id);
  }
});

test("findReusableTaskSession returns the matching (bot,user) session, primary first", async () => {
  const task = await createFixtureTask("primary-first");
  const primaryId = randomUUID();
  const secondaryId = randomUUID();
  try {
    // Non-primary, older — should NOT be chosen even though it's compatible.
    await upsertTaskAssociation({
      taskRef: task.id,
      sessionId: secondaryId,
      botId: "bot-x",
      userId: "user-x",
      source: "DISPATCH",
    });
    // Compatible primary — must win.
    await upsertTaskAssociation({
      taskRef: task.id,
      sessionId: primaryId,
      botId: "bot-x",
      userId: "user-x",
      source: "DISPATCH",
      makePrimary: true,
    });

    const found = await findReusableTaskSession(task.id, "bot-x", "user-x");
    assert.equal(found, primaryId.toLowerCase());
  } finally {
    await deleteFixtureTasks(task.id);
  }
});

test("findReusableTaskSession skips incompatible primary and picks a matching non-primary", async () => {
  const task = await createFixtureTask("mismatch-skip");
  const primaryMismatchId = randomUUID();
  const secondaryMatchId = randomUUID();
  try {
    await upsertTaskAssociation({
      taskRef: task.id,
      sessionId: primaryMismatchId,
      botId: "bot-a",
      userId: "user-a",
      source: "DISPATCH",
      makePrimary: true,
    });
    await upsertTaskAssociation({
      taskRef: task.id,
      sessionId: secondaryMatchId,
      botId: "bot-b",
      userId: "user-b",
      source: "DISPATCH",
    });

    const found = await findReusableTaskSession(task.id, "bot-b", "user-b");
    assert.equal(found, secondaryMatchId.toLowerCase());
    const nothing = await findReusableTaskSession(task.id, "bot-c", "user-c");
    assert.equal(nothing, null);
  } finally {
    await deleteFixtureTasks(task.id);
  }
});

test("createNonActivatingSession posts activate=false and returns the minted session id", async () => {
  const minted = randomUUID();
  let seenBody: unknown = null;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(input), "http://llm-bawt/v1/sessions");
    assert.ok(init?.signal instanceof AbortSignal);
    seenBody = init?.body ? JSON.parse(String(init.body)) : null;
    return jsonResponse({
      session_id: minted,
      bot_id: "bot-a",
      user_id: "user-a",
      status: "archived",
      rotated: false,
    });
  }) as typeof fetch;

  const sid = await createNonActivatingSession({
    llmUrl: "http://llm-bawt",
    botId: "bot-a",
    userId: "user-a",
    fetchImpl,
  });

  assert.equal(sid, minted.toLowerCase());
  assert.deepEqual(seenBody, {
    bot_id: "bot-a",
    user: "user-a",
    activate: false,
  });
});

test("createNonActivatingSession refuses a response that reports rotated=true", async () => {
  const fetchImpl = (async () =>
    jsonResponse({
      session_id: randomUUID(),
      bot_id: "bot-a",
      user_id: "user-a",
      status: "active",
      rotated: true,
    })) as typeof fetch;
  await assert.rejects(
    createNonActivatingSession({
      llmUrl: "http://llm-bawt",
      botId: "bot-a",
      userId: "user-a",
      fetchImpl,
    }),
    (error: unknown) =>
      error instanceof TaskDispatchSessionError && error.code === "INVALID_RESPONSE",
  );
});

test("createNonActivatingSession maps non-2xx responses to LLM_BAWT_REJECTED", async () => {
  const fetchImpl = (async () =>
    new Response("boom", { status: 500 })) as typeof fetch;
  await assert.rejects(
    createNonActivatingSession({
      llmUrl: "http://llm-bawt",
      botId: "bot-a",
      userId: "user-a",
      fetchImpl,
    }),
    (error: unknown) =>
      error instanceof TaskDispatchSessionError && error.code === "LLM_BAWT_REJECTED",
  );
});

test("createNonActivatingSession maps network errors to LLM_BAWT_UNREACHABLE", async () => {
  const fetchImpl = (async () => {
    throw new Error("ECONNREFUSED");
  }) as typeof fetch;
  await assert.rejects(
    createNonActivatingSession({
      llmUrl: "http://llm-bawt",
      botId: "bot-a",
      userId: "user-a",
      fetchImpl,
    }),
    (error: unknown) =>
      error instanceof TaskDispatchSessionError && error.code === "LLM_BAWT_UNREACHABLE",
  );
});

test("createNonActivatingSession bounds the fetch and maps timeout rejection to unreachable", async () => {
  const signal = AbortSignal.abort(new DOMException("session request timed out", "TimeoutError"));
  const timeout = mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    assert.equal(milliseconds, 5000);
    return signal;
  });
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    assert.equal(init?.signal, signal);
    signal.throwIfAborted();
    throw new Error("expected the deadline to abort");
  }) as typeof fetch;
  try {
    await assert.rejects(
      createNonActivatingSession({
        llmUrl: "http://llm-bawt", botId: "bot-a", userId: "user-a", fetchImpl,
      }),
      (error: unknown) => error instanceof TaskDispatchSessionError
        && error.code === "LLM_BAWT_UNREACHABLE"
        && error.message.includes("session request timed out"),
    );
    assert.equal(timeout.mock.callCount(), 1);
  } finally {
    timeout.mock.restore();
  }
});

test("resolveTaskDispatchSession reuses the primary compatible session and skips llm-bawt", async () => {
  const task = await createFixtureTask("reuse-primary");
  const sessionId = randomUUID();
  try {
    await upsertTaskAssociation({
      taskRef: task.id,
      sessionId,
      botId: "bot-a",
      userId: "user-a",
      source: "DISPATCH",
    });
    const rejectingFetch = (async () => {
      throw new Error("should not call llm-bawt");
    }) as typeof fetch;
    const resolution = await resolveTaskDispatchSession({
      taskId: task.id,
      botId: "bot-a",
      userId: "user-a",
      llmUrl: "http://llm-bawt",
      fetchImpl: rejectingFetch,
    });
    assert.equal(resolution.sessionId, sessionId.toLowerCase());
    assert.equal(resolution.reused, true);
  } finally {
    await deleteFixtureTasks(task.id);
  }
});

test("resolveTaskDispatchSession opens a non-activating session when nothing compatible exists", async () => {
  const task = await createFixtureTask("open-new");
  const mismatchId = randomUUID();
  const mintedId = randomUUID();
  try {
    // Primary is owned by a different (bot,user) — the mismatched dispatch
    // must NOT silently piggy-back on it.
    await upsertTaskAssociation({
      taskRef: task.id,
      sessionId: mismatchId,
      botId: "bot-a",
      userId: "user-a",
      source: "DISPATCH",
      makePrimary: true,
    });

    let sawActivateFalse = false;
    const fetchImpl = (async (_input, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sawActivateFalse = body.activate === false;
      return jsonResponse({
        session_id: mintedId,
        bot_id: "bot-b",
        user_id: "user-b",
        status: "archived",
        rotated: false,
      });
    }) as typeof fetch;

    const resolution = await resolveTaskDispatchSession({
      taskId: task.id,
      botId: "bot-b",
      userId: "user-b",
      llmUrl: "http://llm-bawt",
      fetchImpl,
    });
    assert.equal(sawActivateFalse, true);
    assert.equal(resolution.sessionId, mintedId.toLowerCase());
    assert.equal(resolution.reused, false);
  } finally {
    await deleteFixtureTasks(task.id);
  }
});

test("continuation targets the bot's most recent task conversation, not the older primary", async () => {
  const task = await createFixtureTask("continue-latest");
  const primaryId = randomUUID();
  const latestId = randomUUID();
  const otherBotId = randomUUID();
  try {
    await upsertTaskAssociation({
      taskRef: task.id, sessionId: primaryId, botId: "bot-x", userId: "user-x",
      source: "DISPATCH", makePrimary: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await upsertTaskAssociation({
      taskRef: task.id, sessionId: latestId, botId: "bot-x", userId: "user-x", source: "AGENT",
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Another bot's newer work on the task is never this bot's conversation.
    await upsertTaskAssociation({
      taskRef: task.id, sessionId: otherBotId, botId: "bot-y", userId: "user-x", source: "AGENT",
    });

    assert.equal(await findReusableTaskSession(task.id, "bot-x", "user-x"), primaryId.toLowerCase(),
      "ordinary dispatch keeps its primary-first rule");
    assert.equal(await findContinuationSession(task.id, "bot-x", "user-x"), latestId.toLowerCase());
    let fetched = false;
    const fetchImpl = (async () => { fetched = true; return jsonResponse({}); }) as typeof fetch;
    const resolved = await resolveTaskDispatchSession({
      taskId: task.id, botId: "bot-x", userId: "user-x", llmUrl: "http://llm-bawt",
      continueConversation: true, fetchImpl,
    });
    assert.deepEqual(resolved, { sessionId: latestId.toLowerCase(), reused: true });
    assert.equal(fetched, false);
  } finally {
    await deleteFixtureTasks(task.id);
  }
});

test("continuation never mints a fresh session when the bot has no task conversation", async () => {
  const task = await createFixtureTask("continue-none");
  try {
    await upsertTaskAssociation({
      taskRef: task.id, sessionId: randomUUID(), botId: "bot-y", userId: "user-x", source: "AGENT",
    });
    let fetched = false;
    const fetchImpl = (async () => { fetched = true; return jsonResponse({ session_id: randomUUID() }); }) as typeof fetch;
    await assert.rejects(
      resolveTaskDispatchSession({
        taskId: task.id, botId: "bot-x", userId: "user-x", llmUrl: "http://llm-bawt",
        continueConversation: true, fetchImpl,
      }),
      (error: unknown) => error instanceof TaskDispatchSessionError && error.code === "NO_TASK_CONVERSATION",
    );
    assert.equal(fetched, false, "no session is opened to fake a continuation");
  } finally {
    await deleteFixtureTasks(task.id);
  }
});

test("continuation lookup runs on the client it is given (a caller's locked transaction)", async () => {
  const seen: unknown[] = [];
  const client = { agentTaskSession: { findFirst: async (args: unknown) => { seen.push(args); return { sessionId: "tx-session" }; } } };
  assert.equal(await findContinuationSession("task-z", "bot-z", "user-z", client as never), "tx-session");
  assert.deepEqual(seen, [{
    where: { taskId: "task-z", botId: "bot-z", userId: "user-z" },
    select: { sessionId: true },
    orderBy: [{ lastUsedAt: "desc" }, { linkedAt: "desc" }],
  }]);
});
