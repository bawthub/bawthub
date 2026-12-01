import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";

let state: any = null;
const events: any[] = [];

function applyData(current: any, data: any) {
  return {
    ...current,
    ...data,
    updatedAt: new Date(),
    createdAt: current?.createdAt ?? new Date(),
  };
}

const client: any = {
  $queryRaw: async () => [{ id: "task-1" }],
  agentTask: {
    findUnique: async () => ({ id: "task-1" }),
  },
  agentInitiativeState: {
    findUnique: async () => state,
    create: async ({ data }: any) => {
      state = applyData(null, data);
      return state;
    },
    update: async ({ data }: any) => {
      state = applyData(state, data);
      return state;
    },
  },
  agentInitiativeEvent: {
    create: async ({ data }: any) => {
      events.push(data);
      return data;
    },
    findMany: async () => [...events].reverse(),
  },
};

const prismaFake: any = {
  ...client,
  $transaction: async (run: (tx: typeof client) => Promise<unknown>) => run(client),
};

let store: typeof import("./initiativeStore");

before(async () => {
  mock.module("./prisma", { namedExports: { prisma: prismaFake } });
  store = await import("./initiativeStore");
});

beforeEach(() => {
  state = null;
  events.length = 0;
});

const snapshot = {
  mandateVersion: "continuous-development-v1",
  objective: "Continue the product without losing ownership.",
  acceptanceCriteria: "A fresh turn resumes from durable state.",
  currentTaskRef: "TASK-892",
  nextAction: "Run the next bounded verification.",
  completedEvidence: [],
  blockers: [],
  operationIds: [],
  pendingCallbacks: [],
};
const run = {
  sessionId: "session-1",
  turnId: "turn-1",
  triggerMessageId: "message-1",
  botId: "loopy",
};

test("one live initiative lease rejects a competing recurring run", async () => {
  const first = await store.acquireInitiativeLease({ taskRef: "TASK-892", snapshot, run });
  assert.ok(first);
  assert.equal(first.state.generation, 0);
  assert.equal("leaseTokenHash" in first.state, false);

  await assert.rejects(
    store.acquireInitiativeLease({ taskRef: "TASK-892", snapshot, run }),
    /initiative lease is held/,
  );
  assert.equal(events.length, 1);
});

test("checkpoint generation CAS rejects stale writes", async () => {
  const acquired = await store.acquireInitiativeLease({ taskRef: "TASK-892", snapshot, run });
  assert.ok(acquired);

  const written = await store.writeInitiativeCheckpoint({
    taskRef: "TASK-892",
    snapshot: { ...snapshot, nextAction: "Inspect operation receipt." },
    run,
    runId: acquired.state.runId!,
    leaseToken: acquired.leaseToken,
    expectedGeneration: 0,
    event: { kind: "operation.intent", operationKey: "op-1", operationId: "job-1" },
  });
  assert.equal(written?.generation, 1);

  await assert.rejects(
    store.writeInitiativeCheckpoint({
      taskRef: "TASK-892",
      snapshot,
      run,
      runId: acquired.state.runId!,
      leaseToken: acquired.leaseToken,
      expectedGeneration: 0,
    }),
    /stale initiative generation/,
  );
});

test("expired lease can be taken over but old owner cannot write", async () => {
  const first = await store.acquireInitiativeLease({ taskRef: "TASK-892", snapshot, run });
  assert.ok(first);
  state.leaseExpiresAt = new Date(Date.now() - 1_000);

  const successor = await store.acquireInitiativeLease({
    taskRef: "TASK-892",
    snapshot: { ...snapshot, unresolvedUncertainty: "Inspect prior operation evidence." },
    run: { ...run, sessionId: "session-2", triggerMessageId: "message-2" },
    expectedGeneration: 0,
  });
  assert.ok(successor);
  assert.equal(successor.state.generation, 1);
  assert.notEqual(successor.state.runId, first.state.runId);

  await assert.rejects(
    store.writeInitiativeCheckpoint({
      taskRef: "TASK-892",
      snapshot,
      run,
      runId: first.state.runId!,
      leaseToken: first.leaseToken,
      expectedGeneration: 1,
    }),
    /lease token or run does not match/,
  );
});

test("released lease preserves checkpoint and permits the next run", async () => {
  const first = await store.acquireInitiativeLease({ taskRef: "TASK-892", snapshot, run });
  assert.ok(first);
  const released = await store.writeInitiativeCheckpoint({
    taskRef: "TASK-892",
    snapshot: { ...snapshot, nextAction: "Resume from a fresh turn." },
    run,
    runId: first.state.runId!,
    leaseToken: first.leaseToken,
    expectedGeneration: 0,
    releaseLease: true,
  });
  assert.equal(released?.generation, 1);
  assert.equal(released?.leaseExpiresAt, null);

  const next = await store.acquireInitiativeLease({
    taskRef: "TASK-892",
    snapshot: { ...snapshot, nextAction: "Continue the stored action." },
    run: { ...run, sessionId: "session-3", triggerMessageId: "message-3" },
    expectedGeneration: 1,
  });
  assert.equal(next?.state.generation, 2);
});

test("missing or non-string snapshot fields fail as validation errors, not TypeErrors", async () => {
  const { objective: _omit, ...missingObjective } = snapshot;
  await assert.rejects(
    store.acquireInitiativeLease({ taskRef: "TASK-892", snapshot: missingObjective as any, run }),
    (error: Error) => error.message === "objective is required" && !(error instanceof TypeError),
  );
  await assert.rejects(
    store.acquireInitiativeLease({ taskRef: "TASK-892", snapshot: { ...snapshot, nextAction: 7 } as any, run }),
    /nextAction is required/,
  );
  await assert.rejects(
    store.acquireInitiativeLease({ taskRef: "TASK-892", snapshot: { ...snapshot, unresolvedUncertainty: 3 } as any, run }),
    /unresolvedUncertainty must be a string/,
  );
  assert.equal(state, null);
  assert.equal(events.length, 0);
});

test("process death between side-effect intent and outcome leaves the intent for the successor to reconcile", async () => {
  // Owner records intent, then dies before recording the outcome (or the next checkpoint).
  const first = await store.acquireInitiativeLease({ taskRef: "TASK-892", snapshot, run });
  assert.ok(first);
  await store.writeInitiativeCheckpoint({
    taskRef: "TASK-892",
    snapshot: { ...snapshot, nextAction: "Confirm op-7 before retrying it." },
    run,
    runId: first.state.runId!,
    leaseToken: first.leaseToken,
    expectedGeneration: 0,
    event: { kind: "operation.intent", operationKey: "op-7" },
  });
  state.leaseExpiresAt = new Date(Date.now() - 1_000);

  // A fresh session resumes from durable state: the snapshot and the unmatched intent survive.
  const resumed = await store.getInitiativeState("TASK-892");
  assert.equal(resumed?.nextAction, "Confirm op-7 before retrying it.");
  const history = await store.listInitiativeEvents("TASK-892");
  const intents = history!.filter((event: any) => event.operationKey === "op-7");
  assert.deepEqual(intents.map((event: any) => [event.kind, event.outcome]), [["operation.intent", null]]);

  const successor = await store.acquireInitiativeLease({
    taskRef: "TASK-892",
    snapshot: { ...snapshot, unresolvedUncertainty: "op-7 outcome unknown" },
    run: { ...run, sessionId: "session-2", triggerMessageId: "message-2" },
    expectedGeneration: 1,
  });
  assert.ok(successor);

  // The dead owner's late outcome is refused, so it cannot race the reconciliation.
  await assert.rejects(
    store.writeInitiativeCheckpoint({
      taskRef: "TASK-892",
      snapshot,
      run,
      runId: first.state.runId!,
      leaseToken: first.leaseToken,
      expectedGeneration: 2,
      event: { kind: "operation.result", operationKey: "op-7", outcome: "succeeded" },
    }),
    /lease token or run does not match/,
  );

  // The successor records what it found under the same stable key instead of re-running blind.
  const reconciled = await store.writeInitiativeCheckpoint({
    taskRef: "TASK-892",
    snapshot: { ...snapshot, nextAction: "Continue after op-7." },
    run: { ...run, sessionId: "session-2", triggerMessageId: "message-2" },
    runId: successor.state.runId!,
    leaseToken: successor.leaseToken,
    expectedGeneration: 2,
    event: { kind: "operation.reconciled", operationKey: "op-7", outcome: "already_applied" },
  });
  assert.equal(reconciled?.generation, 3);
  assert.deepEqual(
    events.filter((event) => event.operationKey === "op-7").map((event) => [event.kind, event.outcome]),
    [["operation.intent", null], ["operation.reconciled", "already_applied"]],
  );
});
