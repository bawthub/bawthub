import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import type { TaskConversationContext } from "../lib/taskConversationContext";
import { TaskConversationContextError } from "../lib/taskConversationContext";
import { TaskConversationStoreError } from "../lib/taskConversationStore";
import { createTaskContextRoutes } from "./task-context";

function appFor(
  entityId: string,
  loadContext: (taskRef: string, userId: string) => Promise<TaskConversationContext>,
  /** What userGuard resolved; defaults to a non-anonymous actor. */
  user: string | null = entityId === "_anonymous" ? null : entityId,
) {
  const app = new Hono<AppEnv>();
  app.use("/api/*", async (c, next) => {
    if (user) setRequestUser(c, { id: user, email: null, via: entityId === "_anonymous" ? "picker" : "proxy" });
    await next();
  });
  app.route("/", createTaskContextRoutes({ loadContext }));
  return app;
}

const contextFixture: TaskConversationContext = {
  task: { shortId: "TASK-703" },
  continuationSessionId: "00000000-0000-4000-8000-000000000001",
  sessions: [{
    sessionId: "00000000-0000-4000-8000-000000000001",
    botId: "loopy",
    isPrimary: true,
    linkedAt: "2026-08-02T10:00:00.000Z",
    lastUsedAt: "2026-08-02T11:00:00.000Z",
    turns: [{
      turnId: "turn-00000000000000000000000000000001",
      linkedAt: "2026-08-02T10:30:00.000Z",
      associationStatus: "unique",
      ambiguousTaskRefs: [],
      changedFilesStatus: "available",
      turnIdMismatch: false,
      changedFiles: {
        turn_id: "turn-00000000000000000000000000000001",
        files: [{
          turn_id: "turn-00000000000000000000000000000001",
          repo_key: "bawthub",
          repo_label: "BawtHub",
          path: "frontend/server/index.ts",
          old_path: null,
          change_kind: "modified",
          additions: 1,
          deletions: 0,
          binary: false,
          truncated: false,
          has_content: true,
          content_type: "text/typescript",
        }],
        total_files: 1,
        total_additions: 1,
        total_deletions: 0,
      },
    }],
  }],
  partial: false,
  failures: [],
};

test("public task context requires middleware identity and scopes the service call", async () => {
  let call: { taskRef: string; userId: string } | null = null;
  const authenticated = appFor("operator", async (taskRef, userId) => {
    call = { taskRef, userId };
    return contextFixture;
  });
  const response = await authenticated.request("/api/tasks/tasks/TASK-703/conversation-context");
  assert.equal(response.status, 200);
  assert.deepEqual(call, { taskRef: "TASK-703", userId: "operator" });

  const body = await response.json() as Record<string, unknown>;
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes("triggerMessageId"), false);
  assert.equal(serialized.includes("trigger_message_id"), false);
  assert.equal(serialized.includes("taskSessionId"), false);
  assert.equal(serialized.includes("\"id\":"), false);
  assert.equal(serialized.includes("source\""), false);

  // No request user → 401, and a userId param alone does not create one.
  const anonymous = appFor("_anonymous", async () => {
    throw new Error("anonymous request reached service");
  });
  const denied = await anonymous.request("/api/tasks/tasks/TASK-703/conversation-context");
  assert.equal(denied.status, 401);
  const deniedWithParam = await anonymous.request("/api/tasks/tasks/TASK-703/conversation-context?userId=operator");
  assert.equal(deniedWithParam.status, 401);
});

// TASK-1337: on dev/LAN userGuard validates the selected user and sets it
// as the request user; a matching userId param only confirms it.
test("guard-validated selected user scopes the service call", async () => {
  let call: { taskRef: string; userId: string } | null = null;
  const app = appFor("_anonymous", async (taskRef, userId) => {
    call = { taskRef, userId };
    return contextFixture;
  }, "operator");
  const response = await app.request(
    "/api/tasks/tasks/TASK-703/conversation-context?userId=operator",
  );
  assert.equal(response.status, 200);
  assert.deepEqual(call, { taskRef: "TASK-703", userId: "operator" });
});

// A userId param naming anyone but the request user is refused, never
// silently overridden.
test("a userId param that differs from the request user → 403, service untouched", async () => {
  let call: { taskRef: string; userId: string } | null = null;
  const app = appFor("operator", async (taskRef, userId) => {
    call = { taskRef, userId };
    return contextFixture;
  });
  const response = await app.request(
    "/api/tasks/tasks/TASK-703/conversation-context?userId=evil",
  );
  assert.equal(response.status, 403);
  assert.equal(call, null);
});

test("route validates task refs and maps task-not-found and limit failures", async () => {
  const invalid = await appFor("operator", async () => contextFixture)
    .request(`/api/tasks/tasks/${"x".repeat(65)}/conversation-context`);
  assert.equal(invalid.status, 400);

  const missing = await appFor("operator", async () => {
    throw new TaskConversationStoreError("TASK_NOT_FOUND", "Task TASK-404 was not found");
  }).request("/api/tasks/tasks/TASK-404/conversation-context");
  assert.equal(missing.status, 404);

  const excessive = await appFor("operator", async () => {
    throw new TaskConversationContextError("TOO_MANY_TURNS", "too many linked turns");
  }).request("/api/tasks/tasks/TASK-703/conversation-context");
  assert.equal(excessive.status, 413);
});
