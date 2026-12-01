import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { before, mock } from "node:test";
import { createTaskConversationTestDb } from "./taskConversationTestDb";
import { MAX_TASK_CONTEXT_TURNS, TaskConversationContextError } from "./taskConversationContextLimits";

const prisma = createTaskConversationTestDb();
const turnReads = mock.method(prisma.agentTaskTurn, "findMany");
const sessionReads = mock.method(prisma.agentTaskSession, "findMany");
let store: typeof import("./taskConversationStore");
before(async () => {
  mock.module("./prisma", { namedExports: { prisma } });
  store = await import("./taskConversationStore");
});

async function fixture(owned: number, foreign = 0) {
  const task = await prisma.agentTask.create({
    data: { shortId: `TASK-${BigInt(`0x${randomUUID().replaceAll("-", "")}`)}`, title: "synthetic context" },
  });
  const sessions = [];
  for (const [userId, count] of [["owner", owned], ["other", foreign]] as const) {
    const sessionId = randomUUID();
    await prisma.agentConversationIdentity.create({ data: { sessionId, userId, botId: "synthetic" } });
    const session = await prisma.agentTaskSession.create({
      data: {
        taskId: task.id, sessionId, userId, botId: "synthetic", source: "AGENT",
        isPrimary: userId === "other",
      },
    });
    sessions.push(session);
    for (let i = 0; i < count; i++) {
      await prisma.agentTaskTurn.create({ data: {
        taskSessionId: session.id, triggerMessageId: randomUUID(), turnId: null,
        source: "AGENT", linkedAt: new Date(1_700_000_000_000 + i),
      } });
    }
  }
  turnReads.mock.resetCalls();
  sessionReads.mock.resetCalls();
  return { task, sessions };
}

test("zero owned turns keeps empty navigation, ignores 501 foreign turns before materialization", async () => {
  const { task, sessions } = await fixture(0, 501);
  const result = await store.listUserTaskAssociations(task.shortId, "owner");
  assert.equal(result.sessions.length, 1);
  assert.equal(result.sessions[0].sessionId, sessions[0].sessionId);
  assert.deepEqual(result.sessions[0].turns, []);
  assert.equal(result.continuationSessionId, sessions[0].sessionId);
  assert.deepEqual(turnReads.mock.calls[0].arguments[0], {
    where: { taskSession: { taskId: task.id, userId: "owner" } },
    take: 501,
    orderBy: [{ linkedAt: "asc" }, { id: "asc" }],
  });
  assert.deepEqual(sessionReads.mock.calls[0].arguments[0], {
    where: { taskId: task.id, userId: "owner" },
    orderBy: [{ isPrimary: "desc" }, { lastUsedAt: "desc" }, { id: "asc" }],
  });
});

test("exactly 500 owned links pass with stable turn order and the internal API remains complete", async () => {
  const { task, sessions } = await fixture(MAX_TASK_CONTEXT_TURNS, 501);
  const result = await store.listUserTaskAssociations(task.id, "owner");
  assert.equal(result.sessions.length, 1);
  assert.equal(result.sessions[0].turns.length, 500);
  assert.ok(result.sessions[0].turns.every((turn, i, turns) =>
    i === 0 || turn.linkedAt >= turns[i - 1].linkedAt));
  assert.equal(turnReads.mock.callCount(), 1);
  assert.equal(sessionReads.mock.callCount(), 1);
  const internal = await store.listTaskAssociations(task.id);
  assert.deepEqual(internal.sessions.map((session) => session.userId), ["other", "owner"]);
  assert.equal(internal.sessions[0].turns.length, 501);
  assert.equal(internal.sessions[1].turns.length, 500);
  assert.equal(internal.continuationSessionId, sessions[1].sessionId);
});

test("501 owned links fail before querying or grouping sessions", async () => {
  const { task } = await fixture(MAX_TASK_CONTEXT_TURNS + 1);
  await assert.rejects(store.listUserTaskAssociations(task.id, "owner"),
    (error: unknown) => error instanceof TaskConversationContextError && error.code === "TOO_MANY_TURNS");
  assert.equal(turnReads.mock.callCount(), 1);
  assert.equal(turnReads.mock.calls[0].arguments[0]?.take, 501);
  assert.equal(sessionReads.mock.callCount(), 0);
});

test("browser groups preserve primary/recent session order and linkedAt/id turn ties", async () => {
  const { task, sessions } = await fixture(2);
  await prisma.agentTaskSession.updateMany({ where: { taskId: task.id }, data: { isPrimary: false } });
  await prisma.agentTaskSession.update({ where: { id: sessions[0].id }, data: { isPrimary: true } });
  const sessionId = randomUUID();
  await prisma.agentConversationIdentity.create({ data: { sessionId, userId: "owner", botId: "synthetic" } });
  const second = await prisma.agentTaskSession.create({ data: {
    taskId: task.id, sessionId, userId: "owner", botId: "synthetic", source: "AGENT",
    lastUsedAt: new Date("2030-01-01T00:00:00Z"),
  } });
  for (const id of ["z-tie", "a-tie"]) {
    await prisma.agentTaskTurn.create({ data: {
      id, taskSessionId: second.id, triggerMessageId: randomUUID(), source: "AGENT", turnId: null,
      linkedAt: new Date(1_700_000_000_000),
    } });
  }
  const browser = await store.listUserTaskAssociations(task.id, "owner");
  const internal = await store.listTaskAssociations(task.id);
  const ownedInternal = internal.sessions.filter((session) => session.userId === "owner");
  assert.deepEqual(browser.sessions, ownedInternal);
  assert.deepEqual(browser.sessions[1].turns.map((turn) => turn.id), ["a-tie", "z-tie"]);
  assert.equal(browser.continuationSessionId, sessions[0].sessionId);
});

test("missing tasks retain the established not-found error", async () => {
  await assert.rejects(store.listUserTaskAssociations("TASK-9999999999999", "owner"),
    (error: unknown) => error instanceof store.TaskConversationStoreError && error.code === "TASK_NOT_FOUND");
});
