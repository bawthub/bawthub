/**
 * TASK-705 public attach/link/unlink route tests.
 *
 * Same identity/ownership shape as task-primary.test.ts:
 *   - the guard-validated user (TASK-1337) scopes every call; a ?userId=
 *     param can only confirm it, a different value → 403
 *   - no validated user → 401
 *   - foreign-owned or nonexistent session → uniform 404 (no leak)
 *   - null user_id on session → fail closed (al fix)
 *   - null bot_id on session → 502 (upstream contract broken)
 *   - store-derived botId is authority; client body botId is a hint only
 *   - unlink verbs pass owner={userId} to the store (no separate list/verify)
 *   - primary-session DELETE returns promotedSessionId so the UI can update
 *     without a guess-refetch (al fix — the store already promotes atomically)
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import {
  TaskConversationStoreError,
  type TaskConversationSession,
  type UpsertTaskAssociationInput,
} from "../lib/taskConversationStore";
import { createTaskLinkRoutes } from "./task-link";

const OPERATOR_SESSION = "00000000-0000-4000-8000-000000000001";
const OTHER_SESSION = "00000000-0000-4000-8000-000000000002";
const TRIGGER_MSG = "00000000-0000-4000-8000-00000000ff01";
const TURN_ID = "turn-0123456789abcdef0123456789abcdef";

function sessionRow(
  overrides: Partial<TaskConversationSession> & {
    sessionId: string;
    userId: string;
  },
): TaskConversationSession {
  return {
    id: `assoc-${overrides.sessionId}`,
    taskId: "task-1",
    botId: "loopy",
    isPrimary: false,
    source: "MANUAL",
    linkedAt: new Date("2026-08-02T10:00:00.000Z"),
    lastUsedAt: new Date("2026-08-02T11:00:00.000Z"),
    turns: [],
    ...overrides,
  };
}

interface AppOptions {
  sessionInfo?: {
    id: string;
    bot_id: string | null;
    user_id: string | null;
  } | { status: number };
  upsert?: (input: UpsertTaskAssociationInput) => Promise<TaskConversationSession>;
  unlinkTurn?: (
    taskRef: string,
    sessionId: string,
    triggerMessageId: string,
    owner?: { userId: string },
  ) => Promise<{ deleted: boolean }>;
  unlinkSession?: (
    taskRef: string,
    sessionId: string,
    owner?: { userId: string },
  ) => Promise<{ deleted: boolean; promotedSessionId: string | null }>;
  onSessionFetch?: (url: string) => void;
}

/** `user` is what userGuard resolved; it defaults to a non-anonymous actor. */
function appFor(entityId: string, opts: AppOptions & { user?: string | null } = {}) {
  const app = new Hono<AppEnv>();
  const user = opts.user !== undefined ? opts.user : entityId === "_anonymous" ? null : entityId;
  app.use("/api/*", async (c, next) => {
    if (user) setRequestUser(c, { id: user, email: null, via: entityId === "_anonymous" ? "picker" : "proxy" });
    await next();
  });
  app.route(
    "/",
    createTaskLinkRoutes({
      resolveLlmBaseUrl: async () => "http://app:8642",
      fetchImpl: (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        opts.onSessionFetch?.(url);
        const info = opts.sessionInfo;
        if (!info) {
          return new Response(null, { status: 404 });
        }
        if ("status" in info) {
          return new Response(null, { status: info.status });
        }
        return new Response(JSON.stringify(info), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
      upsert:
        opts.upsert
        ?? (async (input) =>
          sessionRow({
            sessionId: input.sessionId,
            userId: input.userId,
            botId: input.botId,
            source: input.source,
          })),
      unlinkTurn:
        opts.unlinkTurn
        ?? (async () => ({ deleted: true })),
      unlinkSession:
        opts.unlinkSession
        ?? (async () => ({ deleted: true, promotedSessionId: null })),
    }),
  );
  return app;
}

// ── PUT attach session ──────────────────────────────────────────────

test("PUT attach: 401 when the guard resolved no user, even with a userId param", async () => {
  const withParam = await appFor("_anonymous").request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}?userId=operator`,
    { method: "PUT", body: JSON.stringify({ botId: "loopy" }) },
  );
  assert.equal(withParam.status, 401);

  const app = appFor("_anonymous");
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}`,
    { method: "PUT", body: JSON.stringify({ botId: "loopy" }) },
  );
  assert.equal(res.status, 401);
});

test("PUT attach: guard-validated selected user scopes the attach; a matching ?userId= confirms it", async () => {
  let received: UpsertTaskAssociationInput | null = null;
  const app = appFor("_anonymous", {
    user: "operator",
    sessionInfo: { id: OPERATOR_SESSION, bot_id: "loopy", user_id: "operator" },
    upsert: async (input) => {
      received = input;
      return sessionRow({
        sessionId: input.sessionId,
        userId: input.userId,
        botId: input.botId,
        source: input.source,
      });
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}?userId=operator`,
    {
      method: "PUT",
      body: JSON.stringify({ source: "MANUAL", botId: "loopy" }),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(received!.userId, "operator");
  assert.equal(received!.botId, "loopy");
  assert.equal(received!.source, "MANUAL");
  assert.equal(received!.turn, undefined);
});

test("PUT attach: a ?userId= that differs from the request user → 403 before any upstream call", async () => {
  let fetched = false;
  const app = appFor("someone-else", {
    sessionInfo: { id: OPERATOR_SESSION, bot_id: "loopy", user_id: "operator" },
    onSessionFetch: () => { fetched = true; },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}?userId=operator`,
    { method: "PUT", body: JSON.stringify({ botId: "loopy" }) },
  );
  assert.equal(res.status, 403);
  assert.equal(fetched, false);
});

test("PUT attach: ownership is checked as the request user", async () => {
  let sessionFetchUrl = "";
  const app = appFor("someone-else", {
    sessionInfo: { id: OPERATOR_SESSION, bot_id: "loopy", user_id: "operator" },
    onSessionFetch: (url) => {
      sessionFetchUrl = url;
    },
    upsert: async () => {
      throw new Error("upsert must not be reached when ownership fails");
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}`,
    {
      method: "PUT",
      body: JSON.stringify({ botId: "loopy" }),
    },
  );
  assert.equal(res.status, 404);
  // The upstream session-info query MUST carry the request user — that's the
  // whole point of the ownership gate.
  assert.ok(sessionFetchUrl.includes("user=someone-else"));
});

test("PUT attach: fails closed when llm-bawt SessionInfo.user_id is null", async () => {
  const app = appFor("operator", {
    sessionInfo: { id: OPERATOR_SESSION, bot_id: "loopy", user_id: null },
    upsert: async () => {
      throw new Error("upsert must not be reached when user_id is null");
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}`,
    { method: "PUT", body: JSON.stringify({ botId: "loopy" }) },
  );
  assert.equal(res.status, 404);
});

test("PUT attach: derives botId from SessionInfo, ignores client hint at storage layer", async () => {
  let received: UpsertTaskAssociationInput | null = null;
  const app = appFor("operator", {
    // llm-bawt says the session belongs to loopy; client claims byte in body.
    sessionInfo: { id: OPERATOR_SESSION, bot_id: "loopy", user_id: "operator" },
    upsert: async (input) => {
      received = input;
      return sessionRow({
        sessionId: input.sessionId,
        userId: input.userId,
        botId: input.botId,
        source: input.source,
      });
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}`,
    { method: "PUT", body: JSON.stringify({ botId: "byte" }) },
  );
  assert.equal(res.status, 200);
  assert.equal(
    received!.botId,
    "loopy",
    "server must use SessionInfo.bot_id, not the client's body hint",
  );
});

test("PUT attach: 400 when botId hint missing (needed to hit the right verify endpoint)", async () => {
  const app = appFor("operator");
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}`,
    { method: "PUT", body: JSON.stringify({}) },
  );
  assert.equal(res.status, 400);
});

test("PUT attach: 400 on invalid task ref and 400 on invalid sessionId", async () => {
  const badTask = await appFor("operator").request(
    `/api/tasks/tasks/${"x".repeat(65)}/conversation-context/sessions/${OPERATOR_SESSION}`,
    { method: "PUT", body: JSON.stringify({ botId: "loopy" }) },
  );
  assert.equal(badTask.status, 400);
  const badSession = await appFor("operator").request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/not-a-uuid`,
    { method: "PUT", body: JSON.stringify({ botId: "loopy" }) },
  );
  assert.equal(badSession.status, 400);
});

test("PUT attach: TASK_NOT_FOUND from store → 404", async () => {
  const app = appFor("operator", {
    sessionInfo: { id: OPERATOR_SESSION, bot_id: "loopy", user_id: "operator" },
    upsert: async () => {
      throw new TaskConversationStoreError("TASK_NOT_FOUND", "Task TASK-999 not found");
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-999/conversation-context/sessions/${OPERATOR_SESSION}`,
    { method: "PUT", body: JSON.stringify({ botId: "loopy" }) },
  );
  assert.equal(res.status, 404);
});

// ── PUT link turn ───────────────────────────────────────────────────

test("PUT link turn: happy path stores exact turn with CHAT default source", async () => {
  let received: UpsertTaskAssociationInput | null = null;
  const app = appFor("operator", {
    sessionInfo: { id: OPERATOR_SESSION, bot_id: "loopy", user_id: "operator" },
    upsert: async (input) => {
      received = input;
      return sessionRow({
        sessionId: input.sessionId,
        userId: input.userId,
        botId: input.botId,
        source: input.source,
      });
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}/turns/${TRIGGER_MSG}`,
    {
      method: "PUT",
      body: JSON.stringify({ botId: "loopy", turnId: TURN_ID }),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(received!.source, "CHAT", "default source for link turn is CHAT (auto-link path)");
  assert.deepEqual(received!.turn, {
    triggerMessageId: TRIGGER_MSG,
    turnId: TURN_ID,
    source: "CHAT",
  });
});

test("PUT link turn: MANUAL source when body says so", async () => {
  let received: UpsertTaskAssociationInput | null = null;
  const app = appFor("operator", {
    sessionInfo: { id: OPERATOR_SESSION, bot_id: "loopy", user_id: "operator" },
    upsert: async (input) => {
      received = input;
      return sessionRow({
        sessionId: input.sessionId,
        userId: input.userId,
        botId: input.botId,
        source: input.source,
      });
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}/turns/${TRIGGER_MSG}`,
    {
      method: "PUT",
      body: JSON.stringify({ botId: "loopy", source: "MANUAL" }),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(received!.source, "MANUAL");
  assert.equal(received!.turn?.source, "MANUAL");
});

test("PUT link turn: 400 on invalid trigger message id", async () => {
  const app = appFor("operator");
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}/turns/not-a-uuid`,
    { method: "PUT", body: JSON.stringify({ botId: "loopy" }) },
  );
  assert.equal(res.status, 400);
});

test("PUT link turn: rejects source outside MANUAL|CHAT whitelist by defaulting", async () => {
  let received: UpsertTaskAssociationInput | null = null;
  const app = appFor("operator", {
    sessionInfo: { id: OPERATOR_SESSION, bot_id: "loopy", user_id: "operator" },
    upsert: async (input) => {
      received = input;
      return sessionRow({
        sessionId: input.sessionId,
        userId: input.userId,
        botId: input.botId,
        source: input.source,
      });
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}/turns/${TRIGGER_MSG}`,
    {
      method: "PUT",
      // "AGENT" is a valid enum value in Prisma, but NOT allowed on the public
      // route — the whitelist collapses it to the default (CHAT). Prevents a
      // browser client from writing DISPATCH/AGENT/RECON provenance.
      body: JSON.stringify({ botId: "loopy", source: "AGENT" }),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(received!.source, "CHAT");
});

test("PUT link turn: 502 when llm-bawt SessionInfo.bot_id is null (broken upstream)", async () => {
  const app = appFor("operator", {
    sessionInfo: { id: OPERATOR_SESSION, bot_id: null, user_id: "operator" },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}/turns/${TRIGGER_MSG}`,
    { method: "PUT", body: JSON.stringify({ botId: "loopy" }) },
  );
  assert.equal(res.status, 502);
});

// ── DELETE unlink turn ──────────────────────────────────────────────

test("DELETE turn: passes owner={userId} to the store (no listAssociations round-trip)", async () => {
  let received: { taskRef: string; sessionId: string; trig: string; owner?: { userId: string } } | null = null;
  const app = appFor("operator", {
    unlinkTurn: async (taskRef, sessionId, trig, owner) => {
      received = { taskRef, sessionId, trig, owner };
      return { deleted: true };
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}/turns/${TRIGGER_MSG}`,
    { method: "DELETE" },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(received!.owner, { userId: "operator" });
  assert.deepEqual(await res.json(), { deleted: true });
});

test("DELETE turn: SESSION_NOT_FOUND (foreign-owned OR nonexistent) → uniform 404", async () => {
  const app = appFor("operator", {
    unlinkTurn: async () => {
      throw new TaskConversationStoreError(
        "SESSION_NOT_FOUND",
        `Session ${OTHER_SESSION} is not linked to TASK-705`,
      );
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OTHER_SESSION}/turns/${TRIGGER_MSG}`,
    { method: "DELETE" },
  );
  assert.equal(res.status, 404);
});

test("DELETE turn: {deleted:false} (turn not linked) → 404 too", async () => {
  const app = appFor("operator", {
    unlinkTurn: async () => ({ deleted: false }),
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}/turns/${TRIGGER_MSG}`,
    { method: "DELETE" },
  );
  assert.equal(res.status, 404);
});

// ── DELETE unlink session ───────────────────────────────────────────

test("DELETE session: surfaces promotedSessionId when the store auto-promotes", async () => {
  const REPLACEMENT = "00000000-0000-4000-8000-0000000000ff";
  const app = appFor("operator", {
    unlinkSession: async () => ({ deleted: true, promotedSessionId: REPLACEMENT }),
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}`,
    { method: "DELETE" },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    deleted: true,
    promotedSessionId: REPLACEMENT,
  });
});

test("DELETE session: {deleted:false} (foreign-owned OR nonexistent) → uniform 404", async () => {
  const app = appFor("operator", {
    unlinkSession: async () => ({ deleted: false, promotedSessionId: null }),
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OTHER_SESSION}`,
    { method: "DELETE" },
  );
  assert.equal(res.status, 404);
});

test("DELETE session: 401 when the guard resolved no user", async () => {
  const app = appFor("_anonymous", {
    unlinkSession: async () => {
      throw new Error("must not reach store");
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-705/conversation-context/sessions/${OPERATOR_SESSION}`,
    { method: "DELETE" },
  );
  assert.equal(res.status, 401);
});
