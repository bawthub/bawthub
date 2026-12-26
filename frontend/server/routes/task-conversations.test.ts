// HTTP/security contract tests for TASK-700's association routes against an
// in-process transactional Prisma fake. Public and trusted-internal apps are
// mounted separately exactly as server/index.ts does.
// Run: node --experimental-test-module-mocks --import tsx --test server/routes/task-conversations.test.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { before, mock } from "node:test";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createTaskConversationTestDb } from "../lib/taskConversationTestDb";

const prisma = createTaskConversationTestDb();
const publicApp = new Hono();
const internalApp = new Hono();

before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma } });
  // Link writes publish after commit; that must not reach a live llm-bawt.
  mock.module("../lib/taskWrites/publish", { namedExports: { publishTaskChanged: async () => {} } });
  const { internalTaskConversationRoutes, taskConversationPublicDenialRoutes } =
    await import("./task-conversations");
  // Match production order: denial routes precede CORS so OPTIONS cannot bypass
  // the explicit JSON 404 contract.
  publicApp.route("/", taskConversationPublicDenialRoutes);
  publicApp.use("*", cors());
  internalApp.route("/", internalTaskConversationRoutes);
});

// TASK-793: the internal listener carries no per-endpoint auth — reachability
// is bounded by the docker network (the port is never published). These tests
// prove the *public* surface stays read-only/denied, and the internal surface
// validates its inputs.
function internalHeaders(): Record<string, string> {
  return {
    "content-type": "application/json",
  };
}

function canonicalTurnId(): string {
  return `turn-${randomUUID().replaceAll("-", "")}`;
}

async function createFixtureTask() {
  const token = randomUUID();
  const numericToken = BigInt(`0x${token.replaceAll("-", "")}`).toString();
  return prisma.agentTask.create({
    data: { shortId: `TASK-${numericToken}`, title: `TASK-700 route ${token}` },
    select: { id: true, shortId: true },
  });
}

async function deleteFixtureTask(taskId: string) {
  const sessions = await prisma.agentTaskSession.findMany({
    where: { taskId },
    select: { sessionId: true },
  });
  await prisma.agentTask.deleteMany({ where: { id: taskId } });
  await prisma.agentConversationIdentity.deleteMany({
    where: { sessionId: { in: sessions.map((session) => session.sessionId) } },
  });
}

test("internal resolve validates bodies and answers well-formed requests", async () => {
  const path = "/internal/tasks/associations/resolve";

  const malformed = await internalApp.request(path, {
    method: "POST",
    headers: internalHeaders(),
    body: "{",
  });
  assert.equal(malformed.status, 400);

  const accepted = await internalApp.request(path, {
    method: "POST",
    headers: internalHeaders(),
    body: JSON.stringify({ triggerMessageIds: [randomUUID()] }),
  });
  assert.equal(accepted.status, 200);
});

test("public app is read-only even with spoofed identity headers; internal runtime succeeds", async () => {
  const task = await createFixtureTask();
  const sessionId = randomUUID();
  const triggerMessageId = randomUUID();
  const turnId = canonicalTurnId();
  const provenance = {
    sessionId,
    botId: "loopy",
    userId: "operator",
    source: "AGENT",
    turn: { triggerMessageId, turnId },
  };
  const spoofedHeaders = {
    "content-type": "application/json",
    "x-forwarded-user": "operator",
    "x-auth-request-user": "operator",
  };
  try {
    for (const [path, method, body] of [
      ["/internal", "OPTIONS", undefined],
      ["/internal/tasks/associations/resolve", "OPTIONS", undefined],
      [`/api/tasks/tasks/${task.shortId}/associations`, "GET", undefined],
      [`/api/tasks/tasks/${task.shortId}/associations`, "OPTIONS", undefined],
      [`/api/tasks/tasks/${task.shortId}/associations`, "PUT", provenance],
      [`/api/tasks/tasks/${task.shortId}/associations/manual`, "PUT", provenance],
      ["/api/tasks/associations/resolve", "POST", { triggerMessageIds: [triggerMessageId] }],
      [`/api/tasks/tasks/${task.id}/associations/sessions/${sessionId}/primary`, "PUT", undefined],
      [`/api/tasks/tasks/${task.id}/associations/sessions/${sessionId}`, "DELETE", undefined],
      [`/api/tasks/tasks/${task.id}/associations/sessions/${sessionId}/turns/${triggerMessageId}`, "DELETE", undefined],
    ] as const) {
      const response = await publicApp.request(path, {
        method,
        headers: spoofedHeaders,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
      assert.deepEqual(await response.json(), { error: "Not found" });
    }

    const trustedMutation = await internalApp.request(
      `/internal/tasks/${task.shortId}/associations`,
      {
        method: "PUT",
        headers: internalHeaders(),
        body: JSON.stringify(provenance),
      },
    );
    assert.equal(trustedMutation.status, 200);

    const publicRead = await publicApp.request(
      `/api/tasks/tasks/${task.id}/associations`,
      { headers: { "x-forwarded-user": "mallory" } },
    );
    assert.equal(publicRead.status, 404);
    assert.match(publicRead.headers.get("content-type") ?? "", /^application\/json/);
    assert.deepEqual(await publicRead.json(), { error: "Not found" });

    const internalRead = await internalApp.request(
      `/internal/tasks/${task.id}/associations`,
      { headers: internalHeaders() },
    );
    assert.equal(internalRead.status, 200);
    const internalJson = await internalRead.json() as {
      sessions: Array<{ sessionId: string; turns: Array<{ triggerMessageId: string }> }>;
    };
    assert.equal(internalJson.sessions[0].sessionId, sessionId);
    assert.equal(internalJson.sessions[0].turns[0].triggerMessageId, triggerMessageId);

    const resolved = await internalApp.request("/internal/tasks/associations/resolve", {
      method: "POST",
      headers: internalHeaders(),
      body: JSON.stringify({ triggerMessageIds: [triggerMessageId], turnIds: [turnId] }),
    });
    assert.equal(resolved.status, 200);
    const resolvedJson = await resolved.json() as {
      byTriggerMessageId: Record<string, { status: string; task?: { id: string } }>;
    };
    assert.equal(resolvedJson.byTriggerMessageId[triggerMessageId].status, "unique");
    assert.equal(resolvedJson.byTriggerMessageId[triggerMessageId].task?.id, task.id);

    assert.equal(
      await prisma.agentTaskTurn.count({ where: { triggerMessageId } }),
      1,
    );

    const trustedDelete = await internalApp.request(
      `/internal/tasks/${task.id}/associations/sessions/${sessionId}/turns/${triggerMessageId}`,
      { method: "DELETE", headers: internalHeaders() },
    );
    assert.equal(trustedDelete.status, 200);
    assert.deepEqual(await trustedDelete.json(), { deleted: true });
  } finally {
    await deleteFixtureTask(task.id);
  }
});

test("internal validation rejects malformed identifiers, unknown fields, and oversize actors", async () => {
  const task = await createFixtureTask();
  try {
    const oversizedTask = await internalApp.request(
      `/internal/tasks/${"x".repeat(65)}/associations`,
      { method: "PUT", headers: internalHeaders(), body: "{}" },
    );
    assert.equal(oversizedTask.status, 400);

    const base = {
      sessionId: randomUUID(),
      botId: "loopy",
      userId: "operator",
      source: "AGENT",
      turn: { triggerMessageId: randomUUID(), turnId: canonicalTurnId() },
    };
    for (const patch of [
      { sessionId: "not-a-uuid" },
      { botId: "x".repeat(65) },
      { userId: "x".repeat(65) },
      { unsupported: true },
      { source: "RECON" },
      { turn: { ...base.turn, source: "RECON" } },
      { turn: { ...base.turn, triggerMessageId: "msg-1" } },
      { turn: { ...base.turn, turnId: "turn-not-canonical" } },
      { turn: { ...base.turn, unsupported: true } },
    ]) {
      const response = await internalApp.request(`/internal/tasks/${task.id}/associations`, {
        method: "PUT",
        headers: internalHeaders(),
        body: JSON.stringify({ ...base, ...patch }),
      });
      assert.equal(response.status, 400, JSON.stringify(patch));
    }
  } finally {
    await deleteFixtureTask(task.id);
  }
});

test("batch resolution enforces combined raw/unique limits and deduplicates", async () => {
  const triggerMessageId = randomUUID();
  const turnId = canonicalTurnId();
  const deduped = await internalApp.request("/internal/tasks/associations/resolve", {
    method: "POST",
    headers: internalHeaders(),
    body: JSON.stringify({
      triggerMessageIds: Array.from({ length: 250 }, () => triggerMessageId),
      turnIds: Array.from({ length: 250 }, () => turnId),
    }),
  });
  assert.equal(deduped.status, 200);
  const body = await deduped.json() as {
    byTriggerMessageId: Record<string, unknown>;
    byTurnId: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(body.byTriggerMessageId), [triggerMessageId]);
  assert.deepEqual(Object.keys(body.byTurnId), [turnId]);

  const tooManyRaw = await internalApp.request("/internal/tasks/associations/resolve", {
    method: "POST",
    headers: internalHeaders(),
    body: JSON.stringify({
      triggerMessageIds: Array.from({ length: 251 }, () => triggerMessageId),
      turnIds: Array.from({ length: 250 }, () => turnId),
    }),
  });
  assert.equal(tooManyRaw.status, 400);

  const excessiveUnique = await internalApp.request("/internal/tasks/associations/resolve", {
    method: "POST",
    headers: internalHeaders(),
    body: JSON.stringify({
      triggerMessageIds: Array.from({ length: 101 }, () => randomUUID()),
    }),
  });
  assert.equal(excessiveUnique.status, 400);

  const invalid = await internalApp.request("/internal/tasks/associations/resolve", {
    method: "POST",
    headers: internalHeaders(),
    body: JSON.stringify({ triggerMessageIds: ["not-a-uuid"] }),
  });
  assert.equal(invalid.status, 400);
});

test("malformed JSON and unsupported batch fields are rejected", async () => {
  for (const malformedBody of ["{", "null", ""]) {
    const malformed = await internalApp.request("/internal/tasks/associations/resolve", {
      method: "POST",
      headers: internalHeaders(),
      body: malformedBody,
    });
    assert.equal(malformed.status, 400, JSON.stringify(malformedBody));
  }

  const unsupported = await internalApp.request("/internal/tasks/associations/resolve", {
    method: "POST",
    headers: internalHeaders(),
    body: JSON.stringify({ triggerMessageIds: [randomUUID()], extra: true }),
  });
  assert.equal(unsupported.status, 400);
});
