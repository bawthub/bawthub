import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import {
  TaskConversationStoreError,
  type TaskConversationSession,
} from "../lib/taskConversationStore";
import { createTaskPrimaryRoutes } from "./task-primary";

type Associations = {
  task: { id: string; shortId: string };
  sessions: TaskConversationSession[];
  continuationSessionId: string | null;
};

const OPERATOR_SESSION = "00000000-0000-4000-8000-000000000001";
const OTHER_SESSION = "00000000-0000-4000-8000-000000000002";

function sessionRow(overrides: Partial<TaskConversationSession> & {
  sessionId: string;
  userId: string;
}): TaskConversationSession {
  return {
    id: `assoc-${overrides.sessionId}`,
    taskId: "task-1",
    botId: "loopy",
    isPrimary: false,
    source: "AGENT",
    linkedAt: new Date("2026-08-02T10:00:00.000Z"),
    lastUsedAt: new Date("2026-08-02T11:00:00.000Z"),
    turns: [],
    ...overrides,
  };
}

function appFor(
  entityId: string,
  overrides: {
    listAssociations?: (taskRef: string) => Promise<Associations>;
    setPrimary?: (taskRef: string, sessionId: string) => Promise<TaskConversationSession>;
    /** What userGuard resolved; defaults to a non-anonymous actor. */
    user?: string | null;
  },
) {
  const app = new Hono<AppEnv>();
  const user = overrides.user !== undefined ? overrides.user : entityId === "_anonymous" ? null : entityId;
  app.use("/api/*", async (c, next) => {
    if (user) setRequestUser(c, { id: user, email: null, via: entityId === "_anonymous" ? "picker" : "proxy" });
    await next();
  });
  app.route(
    "/",
    createTaskPrimaryRoutes({
      listAssociations: overrides.listAssociations
        ?? (async () => ({ task: { id: "task-1", shortId: "TASK-704" }, sessions: [], continuationSessionId: null })),
      setPrimary: overrides.setPrimary
        ?? (async (_taskRef, sessionId) => sessionRow({ sessionId, userId: "operator", isPrimary: true })),
    }),
  );
  return app;
}

test("public primary route requires a request user (a userId param alone is not one)", async () => {
  const app = appFor("_anonymous", {
    listAssociations: async () => {
      throw new Error("anonymous request reached loader");
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-704/conversation-context/sessions/${OPERATOR_SESSION}/primary?userId=operator`,
    { method: "PUT" },
  );
  assert.equal(res.status, 401);
});

// TASK-1337: on the dev/LAN boundary userGuard validates the selected user
// and sets it as the request user. Ownership still runs against that user.
test("guard-validated selected user scopes the promotion; a matching userId param confirms it", async () => {
  let promoted: { taskRef: string; sessionId: string } | null = null;
  const app = appFor("_anonymous", {
    user: "operator",
    listAssociations: async () => ({
      task: { id: "task-1", shortId: "TASK-704" },
      sessions: [sessionRow({ sessionId: OPERATOR_SESSION, userId: "operator" })],
      continuationSessionId: null,
    }),
    setPrimary: async (taskRef, sessionId) => {
      promoted = { taskRef, sessionId };
      return sessionRow({ sessionId, userId: "operator", isPrimary: true });
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-704/conversation-context/sessions/${OPERATOR_SESSION}/primary?userId=operator`,
    { method: "PUT" },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(promoted, { taskRef: "TASK-704", sessionId: OPERATOR_SESSION });
});

// A userId param naming anyone but the request user is refused outright.
test("a userId param that differs from the request user → 403, store untouched", async () => {
  const app = appFor("someone-else", {
    listAssociations: async () => {
      throw new Error("mismatched request reached loader");
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-704/conversation-context/sessions/${OPERATOR_SESSION}/primary?userId=operator`,
    { method: "PUT" },
  );
  assert.equal(res.status, 403);
});

// Ownership runs against the request user, so another user's session 404s.
test("request user cannot promote another user's session", async () => {
  let promoted: { taskRef: string; sessionId: string } | null = null;
  const app = appFor("someone-else", {
    listAssociations: async () => ({
      task: { id: "task-1", shortId: "TASK-704" },
      // Session is owned by operator; the caller is someone-else.
      sessions: [sessionRow({ sessionId: OPERATOR_SESSION, userId: "operator" })],
      continuationSessionId: null,
    }),
    setPrimary: async (taskRef, sessionId) => {
      promoted = { taskRef, sessionId };
      return sessionRow({ sessionId, userId: "operator", isPrimary: true });
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-704/conversation-context/sessions/${OPERATOR_SESSION}/primary`,
    { method: "PUT" },
  );
  assert.equal(res.status, 404);
  assert.equal(promoted, null);
});

test("public primary route rejects foreign-owned sessions with a 404", async () => {
  let promoted: { taskRef: string; sessionId: string } | null = null;
  const app = appFor("operator", {
    listAssociations: async () => ({
      task: { id: "task-1", shortId: "TASK-704" },
      sessions: [sessionRow({ sessionId: OTHER_SESSION, userId: "someone-else" })],
      continuationSessionId: null,
    }),
    setPrimary: async (taskRef, sessionId) => {
      promoted = { taskRef, sessionId };
      return sessionRow({ sessionId, userId: "someone-else", isPrimary: true });
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-704/conversation-context/sessions/${OTHER_SESSION}/primary`,
    { method: "PUT" },
  );
  assert.equal(res.status, 404);
  assert.equal(promoted, null);
});

test("public primary route promotes an owned session", async () => {
  let promoted: { taskRef: string; sessionId: string } | null = null;
  const app = appFor("operator", {
    listAssociations: async () => ({
      task: { id: "task-1", shortId: "TASK-704" },
      sessions: [sessionRow({ sessionId: OPERATOR_SESSION, userId: "operator" })],
      continuationSessionId: null,
    }),
    setPrimary: async (taskRef, sessionId) => {
      promoted = { taskRef, sessionId };
      return sessionRow({ sessionId, userId: "operator", isPrimary: true });
    },
  });
  const res = await app.request(
    `/api/tasks/tasks/TASK-704/conversation-context/sessions/${OPERATOR_SESSION}/primary`,
    { method: "PUT" },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(promoted, { taskRef: "TASK-704", sessionId: OPERATOR_SESSION });
  assert.deepEqual(await res.json(), { sessionId: OPERATOR_SESSION, isPrimary: true });
});

test("public primary route validates identifiers and maps store errors", async () => {
  const invalidTask = await appFor("operator", {}).request(
    `/api/tasks/tasks/${"x".repeat(65)}/conversation-context/sessions/${OPERATOR_SESSION}/primary`,
    { method: "PUT" },
  );
  assert.equal(invalidTask.status, 400);

  const invalidSession = await appFor("operator", {}).request(
    "/api/tasks/tasks/TASK-704/conversation-context/sessions/not-a-uuid/primary",
    { method: "PUT" },
  );
  assert.equal(invalidSession.status, 400);

  const missingTask = await appFor("operator", {
    listAssociations: async () => {
      throw new TaskConversationStoreError("TASK_NOT_FOUND", "Task TASK-999 not found");
    },
  }).request(
    `/api/tasks/tasks/TASK-999/conversation-context/sessions/${OPERATOR_SESSION}/primary`,
    { method: "PUT" },
  );
  assert.equal(missingTask.status, 404);

  const conflict = await appFor("operator", {
    listAssociations: async () => ({
      task: { id: "task-1", shortId: "TASK-704" },
      sessions: [sessionRow({ sessionId: OPERATOR_SESSION, userId: "operator" })],
      continuationSessionId: null,
    }),
    setPrimary: async () => {
      throw new TaskConversationStoreError("ASSOCIATION_CONFLICT", "Another primary session already exists");
    },
  }).request(
    `/api/tasks/tasks/TASK-704/conversation-context/sessions/${OPERATOR_SESSION}/primary`,
    { method: "PUT" },
  );
  assert.equal(conflict.status, 409);
});
