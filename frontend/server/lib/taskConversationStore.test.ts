// Exercise the real TASK-700 store against an in-process transactional Prisma
// boundary that serializes concurrent transactions and enforces one primary.
// Run: node --experimental-test-module-mocks --import tsx --test server/lib/taskConversationStore.test.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { before, mock } from "node:test";
import { createTaskConversationTestDb } from "./taskConversationTestDb";

const prisma = createTaskConversationTestDb();
const published: string[][] = [];
let store: typeof import("./taskConversationStore");
let listTaskAssociations: typeof store.listTaskAssociations;
let resolveTaskAssociationsBatch: typeof store.resolveTaskAssociationsBatch;
let setPrimaryTaskSession: typeof store.setPrimaryTaskSession;
let TaskConversationStoreError: typeof store.TaskConversationStoreError;
let unlinkTaskSession: typeof store.unlinkTaskSession;
let unlinkTaskTurn: typeof store.unlinkTaskTurn;
let upsertTaskAssociation: typeof store.upsertTaskAssociation;

before(async () => {
  mock.module("./prisma", { namedExports: { prisma } });
  mock.module("./taskWrites/taskChange", { namedExports: { readTaskChange: async () => null } });
  mock.module("./taskWrites/publish", {
    namedExports: { publishTaskChanged: async (ids: ReadonlySet<string>) => { published.push([...ids]); } },
  });
  store = await import("./taskConversationStore");
  ({ listTaskAssociations, resolveTaskAssociationsBatch, setPrimaryTaskSession,
    TaskConversationStoreError, unlinkTaskSession, unlinkTaskTurn, upsertTaskAssociation } = store);
});

async function createFixtureTask(label: string) {
  const token = randomUUID();
  const numericToken = BigInt(`0x${token.replaceAll("-", "")}`).toString();
  return prisma.agentTask.create({
    data: {
      shortId: `TASK-${numericToken}`,
      title: `TASK-700 ${label} ${token}`,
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

function canonicalTurnId(): string {
  return `turn-${randomUUID().replaceAll("-", "")}`;
}

function associationInput(taskRef: string, suffix: string) {
  return {
    taskRef,
    sessionId: randomUUID(),
    botId: `bot-${suffix}`,
    userId: `user-${suffix}`,
    source: "AGENT" as const,
    turn: {
      triggerMessageId: randomUUID(),
      turnId: canonicalTurnId(),
    },
  };
}

test("duplicate association calls are idempotent while ownership is immutable", async () => {
  const task = await createFixtureTask("duplicate");
  const input = associationInput(task.shortId, "duplicate");
  try {
    const first = await upsertTaskAssociation(input);
    const correctedTurnId = canonicalTurnId();
    const second = await upsertTaskAssociation({
      ...input,
      taskRef: task.id,
      source: "MANUAL",
      turn: { ...input.turn, turnId: correctedTurnId, source: "MANUAL" },
    });

    assert.equal(first.id, second.id);
    assert.equal(second.botId, input.botId);
    assert.equal(second.userId, input.userId);
    assert.equal(second.isPrimary, true);
    assert.equal(second.turns.length, 1);
    assert.equal(second.turns[0].turnId, correctedTurnId);
    assert.equal(second.turns[0].source, "MANUAL");
    assert.equal(await prisma.agentTaskSession.count({ where: { taskId: task.id } }), 1);
    assert.equal(
      await prisma.agentTaskTurn.count({ where: { taskSession: { taskId: task.id } } }),
      1,
    );

    await assert.rejects(
      upsertTaskAssociation({ ...input, botId: "forged-bot" }),
      (error: unknown) => error instanceof TaskConversationStoreError
        && error.code === "ASSOCIATION_CONFLICT",
    );
  } finally {
    await deleteFixtureTasks(task.id);
  }
});

test("multiple sessions stay linked and explicit primary changes are isolated", async () => {
  const task = await createFixtureTask("multiple-sessions");
  const first = associationInput(task.id, "same-owner");
  const second = { ...associationInput(task.id, "same-owner"), userId: first.userId, botId: first.botId };
  try {
    await upsertTaskAssociation(first);
    await upsertTaskAssociation(second);

    let listed = await listTaskAssociations(task.shortId);
    assert.equal(listed.sessions.length, 2);
    assert.equal(listed.continuationSessionId, first.sessionId);
    assert.deepEqual(
      listed.sessions.filter((session) => session.isPrimary).map((session) => session.sessionId),
      [first.sessionId],
    );

    await setPrimaryTaskSession(task.id, second.sessionId, { userId: first.userId });
    listed = await listTaskAssociations(task.id);
    assert.equal(listed.continuationSessionId, second.sessionId);
    assert.deepEqual(
      listed.sessions.filter((session) => session.isPrimary).map((session) => session.sessionId),
      [second.sessionId],
    );
    await assert.rejects(
      setPrimaryTaskSession(task.id, first.sessionId, { userId: "other-user" }),
      (error: unknown) => error instanceof TaskConversationStoreError
        && error.code === "SESSION_NOT_FOUND",
    );
  } finally {
    await deleteFixtureTasks(task.id);
  }
});

test("one exact turn linked to multiple tasks resolves as ambiguous", async () => {
  const taskA = await createFixtureTask("ambiguous-a");
  const taskB = await createFixtureTask("ambiguous-b");
  const triggerMessageId = randomUUID();
  const turnId = canonicalTurnId();
  const missingMessageId = randomUUID();
  const missingTurnId = canonicalTurnId();
  try {
    const shared = {
      sessionId: randomUUID(),
      botId: "bot-shared",
      userId: "user-shared",
      source: "CHAT" as const,
      turn: { triggerMessageId, turnId },
    };
    await upsertTaskAssociation({ taskRef: taskA.id, ...shared });
    await upsertTaskAssociation({ taskRef: taskB.shortId, ...shared });

    const resolved = await resolveTaskAssociationsBatch({
      triggerMessageIds: [triggerMessageId, missingMessageId],
      turnIds: [turnId, missingTurnId],
    });
    const byMessage = resolved.byTriggerMessageId[triggerMessageId];
    const byTurn = resolved.byTurnId[turnId];
    assert.equal(byMessage.status, "ambiguous");
    assert.equal(byTurn.status, "ambiguous");
    if (byMessage.status === "ambiguous") {
      assert.deepEqual(
        new Set(byMessage.tasks.map((task) => task.id)),
        new Set([taskA.id, taskB.id]),
      );
      assert.equal(byMessage.matches.length, 2);
    }
    assert.deepEqual(resolved.byTriggerMessageId[missingMessageId], {
      status: "unassociated",
      matches: [],
    });
    assert.deepEqual(resolved.byTurnId[missingTurnId], {
      status: "unassociated",
      matches: [],
    });
  } finally {
    await deleteFixtureTasks(taskA.id, taskB.id);
  }
});

test("concurrent first links leave exactly one primary session", async () => {
  const task = await createFixtureTask("primary-race");
  try {
    await Promise.all([
      upsertTaskAssociation(associationInput(task.id, "race-a")),
      upsertTaskAssociation(associationInput(task.id, "race-b")),
    ]);

    const sessions = await prisma.agentTaskSession.findMany({ where: { taskId: task.id } });
    assert.equal(sessions.length, 2);
    assert.equal(sessions.filter((session) => session.isPrimary).length, 1);
  } finally {
    await deleteFixtureTasks(task.id);
  }
});

test("global session ownership cannot contradict across tasks or UUID case variants", async () => {
  const taskA = await createFixtureTask("ownership-a");
  const taskB = await createFixtureTask("ownership-b");
  const sessionId = randomUUID();
  const triggerMessageId = randomUUID();
  try {
    const settled = await Promise.allSettled([
      upsertTaskAssociation({
        ...associationInput(taskA.id, "owner-a"),
        sessionId,
        botId: "bot-a",
        userId: "user-a",
        turn: { triggerMessageId, turnId: canonicalTurnId() },
      }),
      upsertTaskAssociation({
        ...associationInput(taskB.id, "owner-b"),
        sessionId: sessionId.toUpperCase(),
        botId: "bot-b",
        userId: "user-b",
        turn: { triggerMessageId: triggerMessageId.toUpperCase(), turnId: canonicalTurnId() },
      }),
    ]);
    assert.equal(settled.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(settled.filter((result) => result.status === "rejected").length, 1);
    const rows = await prisma.agentTaskSession.findMany({ where: { sessionId } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].sessionId, sessionId);

    const resolved = await resolveTaskAssociationsBatch({
      triggerMessageIds: [triggerMessageId.toUpperCase(), triggerMessageId],
    });
    assert.deepEqual(Object.keys(resolved.byTriggerMessageId), [triggerMessageId]);
    assert.equal(resolved.byTriggerMessageId[triggerMessageId].status, "unique");
  } finally {
    await deleteFixtureTasks(taskA.id, taskB.id);
  }
});

test("ownership registry survives final unlink and rejects a different future owner", async () => {
  const taskA = await createFixtureTask("durable-owner-a");
  const taskB = await createFixtureTask("durable-owner-b");
  const sessionId = randomUUID();
  try {
    await upsertTaskAssociation({
      ...associationInput(taskA.id, "durable-owner-a"),
      sessionId,
      botId: "bot-original",
      userId: "user-original",
    });
    assert.deepEqual(await unlinkTaskSession(taskA.id, sessionId), {
      deleted: true,
      promotedSessionId: null,
    });
    assert.equal(await prisma.agentTaskSession.count({ where: { sessionId } }), 0);
    assert.equal(await prisma.agentConversationIdentity.count({ where: { sessionId } }), 1);

    await assert.rejects(
      upsertTaskAssociation({
        ...associationInput(taskB.id, "durable-owner-b"),
        sessionId,
        botId: "bot-forged",
        userId: "user-forged",
      }),
      (error: unknown) => error instanceof TaskConversationStoreError
        && error.code === "ASSOCIATION_CONFLICT",
    );
  } finally {
    await deleteFixtureTasks(taskA.id, taskB.id);
    await prisma.agentConversationIdentity.deleteMany({ where: { sessionId } });
  }
});

test("turn/session unlinking cannot affect another task and promotes replacement", async () => {
  const taskA = await createFixtureTask("unlink-a");
  const taskB = await createFixtureTask("unlink-b");
  const sessionId = randomUUID();
  const triggerMessageId = randomUUID();
  const turnId = canonicalTurnId();
  const owner = { userId: "user-cross-task" };
  try {
    const sameFirst = {
      sessionId,
      botId: "bot-cross-task",
      userId: owner.userId,
      source: "MANUAL" as const,
      turn: { triggerMessageId, turnId },
    };
    await upsertTaskAssociation({ taskRef: taskA.id, ...sameFirst });
    await upsertTaskAssociation({ taskRef: taskB.id, ...sameFirst });
    const replacement = {
      ...associationInput(taskA.id, "replacement"),
      botId: sameFirst.botId,
      userId: sameFirst.userId,
    };
    await upsertTaskAssociation(replacement);

    assert.deepEqual(
      await unlinkTaskTurn(taskA.id, sessionId, triggerMessageId, owner),
      { deleted: true },
    );
    let resolved = await resolveTaskAssociationsBatch({ triggerMessageIds: [triggerMessageId] });
    const afterTurnUnlink = resolved.byTriggerMessageId[triggerMessageId];
    assert.equal(afterTurnUnlink.status, "unique");
    if (afterTurnUnlink.status === "unique") assert.equal(afterTurnUnlink.task.id, taskB.id);

    assert.deepEqual(await unlinkTaskSession(taskA.id, sessionId, owner), {
      deleted: true,
      promotedSessionId: replacement.sessionId,
    });
    const taskAList = await listTaskAssociations(taskA.id);
    const taskBList = await listTaskAssociations(taskB.id);
    assert.equal(taskAList.continuationSessionId, replacement.sessionId);
    assert.equal(taskAList.sessions[0].isPrimary, true);
    assert.equal(taskBList.sessions.length, 1);
    assert.equal(taskBList.sessions[0].sessionId, sessionId);
    assert.equal(taskBList.sessions[0].turns.length, 1);

    resolved = await resolveTaskAssociationsBatch({ turnIds: [turnId] });
    const afterSessionUnlink = resolved.byTurnId[turnId];
    assert.equal(afterSessionUnlink.status, "unique");
    if (afterSessionUnlink.status === "unique") assert.equal(afterSessionUnlink.task.id, taskB.id);

    assert.deepEqual(await unlinkTaskSession(taskB.id, sessionId, { userId: "other-user" }), {
      deleted: false,
      promotedSessionId: null,
    });
  } finally {
    await deleteFixtureTasks(taskA.id, taskB.id);
  }
});

test("every committed link change publishes its task; a no-op or refusal publishes nothing (TASK-4034)", async () => {
  const task = await createFixtureTask("publish");
  const first = associationInput(task.shortId, "publish");
  const second = { ...associationInput(task.shortId, "publish"), taskRef: task.id };
  const publishedBy = async (write: () => Promise<unknown>) => {
    published.length = 0;
    await write();
    await new Promise((resolve) => setImmediate(resolve));
    return published.map((ids) => ids.join());
  };
  try {
    assert.deepEqual(await publishedBy(() => upsertTaskAssociation(first)), [task.id], "named by id, not by short id");
    assert.deepEqual(await publishedBy(() => upsertTaskAssociation(second)), [task.id]);
    assert.deepEqual(await publishedBy(() => setPrimaryTaskSession(task.id, second.sessionId)), [task.id]);
    const unlinkTurn = () => unlinkTaskTurn(task.id, second.sessionId, second.turn.triggerMessageId);
    assert.deepEqual(await publishedBy(unlinkTurn), [task.id]);
    assert.deepEqual(await publishedBy(unlinkTurn), []);
    assert.deepEqual(await publishedBy(() => unlinkTaskSession(task.id, second.sessionId)), [task.id]);
    assert.deepEqual(await publishedBy(() => unlinkTaskSession(task.id, second.sessionId)), []);
    assert.deepEqual(await publishedBy(() => assert.rejects(upsertTaskAssociation({ ...first, botId: "forged-bot" }))), []);
  } finally {
    await deleteFixtureTasks(task.id);
  }
});
