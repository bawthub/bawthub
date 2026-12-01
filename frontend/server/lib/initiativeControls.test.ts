// TASK-894 readiness gate: one fixture initiative driven over several
// invocations through interruption, overlapping wakes, quota backoff, an
// approval wait, a user pause and the retry/no-progress caps.
import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";

let state: any = null;
const events: any[] = [];

const client: any = {
  $queryRaw: async () => [{ id: "task-1" }],
  agentTask: { findUnique: async () => ({ id: "task-1" }) },
  agentInitiativeState: {
    findUnique: async () => state,
    create: async ({ data }: any) => {
      state = { consecutiveDefers: 0, runsWithoutEvidence: 0, runStartEvidenceCount: 0, heldAt: null, deferReason: null, deferUntil: null, deferRef: null, ...data, createdAt: new Date(), updatedAt: new Date() };
      return state;
    },
    update: async ({ data }: any) => {
      state = { ...state, ...data, updatedAt: new Date() };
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
const prismaFake: any = { ...client, $transaction: async (run: any) => run(client) };

let store: typeof import("./initiativeStore");

before(async () => {
  mock.module("./prisma", { namedExports: { prisma: prismaFake } });
  mock.module("./taskLookup", { namedExports: { resolveTaskId: async () => "task-1" } });
  store = await import("./initiativeStore");
});

beforeEach(() => {
  state = null;
  events.length = 0;
});

const plan = {
  mandateVersion: "continuous-development-v1",
  objective: "Ship the fixture feature.",
  acceptanceCriteria: "Three steps done.",
  currentTaskRef: "TASK-894",
  nextAction: "Step 1",
  completedEvidence: [] as unknown[],
};
const run = (n: number) => ({ sessionId: `session-${n}`, turnId: `turn-${n}`, triggerMessageId: `wake-${n}`, botId: "vex" });
const later = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

async function step(n: number, evidence: unknown[], next: string, extra: Record<string, unknown> = {}) {
  const lease = await store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(n), ...extra });
  assert.ok(lease);
  return store.writeInitiativeCheckpoint({
    taskRef: "TASK-894",
    snapshot: { ...plan, completedEvidence: evidence, nextAction: next },
    run: run(n),
    runId: lease.state.runId!,
    leaseToken: lease.leaseToken,
    expectedGeneration: lease.state.generation,
    releaseLease: true,
  });
}

test("invocations without a snapshot resume and advance the same plan", async () => {
  const first = await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(1) });
  await store.writeInitiativeCheckpoint({
    taskRef: "TASK-894",
    snapshot: { ...plan, completedEvidence: ["step 1 commit"], nextAction: "Step 2" },
    run: run(1),
    runId: first!.state.runId!,
    leaseToken: first!.leaseToken,
    expectedGeneration: 0,
    releaseLease: true,
  });
  const resumed = await store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(2) });
  assert.equal(resumed!.state.nextAction, "Step 2");
  assert.deepEqual(resumed!.state.completedEvidence, ["step 1 commit"]);
  assert.equal(events.at(-1).detail.snapshot, "kept");
});

test("a resume without a snapshot cannot create an initiative", async () => {
  await assert.rejects(store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(1) }), /snapshot is required/);
});

test("an interrupted run is taken over after expiry; overlapping wakes before then are refused", async () => {
  await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(1) });
  await assert.rejects(store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(2) }), /lease is held/);
  state.leaseExpiresAt = new Date(Date.now() - 1000);
  const successor = await store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(3) });
  assert.equal(successor!.state.nextAction, "Step 1");
});

test("quota backoff persists its deadline and refuses wakes until it passes", async () => {
  const lease = await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(1) });
  const parked = await store.writeInitiativeCheckpoint({
    taskRef: "TASK-894",
    snapshot: plan,
    run: run(1),
    runId: lease!.state.runId!,
    leaseToken: lease!.leaseToken,
    expectedGeneration: 0,
    defer: { reason: "quota", until: later(600) },
  });
  assert.equal(parked!.leaseExpiresAt, null, "a defer releases the lease");
  assert.equal(parked!.consecutiveDefers, 1);
  await assert.rejects(
    store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(2) }),
    (error: any) => error instanceof store.InitiativeDeferredError && error.deferReason === "quota",
  );
  state.deferUntil = new Date(Date.now() - 1000);
  const after = await store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(3) });
  assert.equal(after!.state.deferReason, null);
});

test("an approval wait refuses repeated ticks until a wake names the same approval", async () => {
  const lease = await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(1) });
  await store.writeInitiativeCheckpoint({
    taskRef: "TASK-894",
    snapshot: plan,
    run: run(1),
    runId: lease!.state.runId!,
    leaseToken: lease!.leaseToken,
    expectedGeneration: 0,
    defer: { reason: "approval", ref: "approval-42" },
  });
  for (const n of [2, 3, 4]) {
    await assert.rejects(store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(n) }), store.InitiativeDeferredError);
  }
  await assert.rejects(
    store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(5), resolvedRef: "approval-7" }),
    store.InitiativeDeferredError,
  );
  const resolved = await store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(6), resolvedRef: "approval-42" });
  assert.equal(resolved!.state.deferRef, null);
});

test("defer input is validated", async () => {
  const lease = await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(1) });
  const base = { taskRef: "TASK-894", snapshot: plan, run: run(1), runId: lease!.state.runId!, leaseToken: lease!.leaseToken, expectedGeneration: 0 };
  await assert.rejects(store.writeInitiativeCheckpoint({ ...base, defer: { reason: "quota" } }), /until is required/);
  await assert.rejects(store.writeInitiativeCheckpoint({ ...base, defer: { reason: "approval" } }), /ref is required/);
  await assert.rejects(store.writeInitiativeCheckpoint({ ...base, defer: { reason: "quota", until: later(-5) } }), /in the future/);
  await assert.rejects(store.writeInitiativeCheckpoint({ ...base, defer: { reason: "quota", until: later(90_000) } }), /exceeds/);
  await assert.rejects(store.writeInitiativeCheckpoint({ ...base, defer: { reason: "nope" } as any }), /quota, approval or failure/);
});

test("the retry cap holds the initiative instead of waking it again", async () => {
  await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(0) });
  state.leaseExpiresAt = new Date(Date.now() - 1000);
  for (let n = 1; n <= store.MAX_CONSECUTIVE_DEFERS; n += 1) {
    state.deferUntil = state.deferUntil ? new Date(Date.now() - 1000) : null;
    const lease = await store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(n) });
    await store.writeInitiativeCheckpoint({
      taskRef: "TASK-894",
      snapshot: plan,
      run: run(n),
      runId: lease!.state.runId!,
      leaseToken: lease!.leaseToken,
      expectedGeneration: lease!.state.generation,
      defer: { reason: "failure", until: later(60) },
    });
  }
  assert.ok(state.heldAt);
  assert.match(state.holdReason, /retry cap/);
  state.deferUntil = new Date(Date.now() - 1000);
  await assert.rejects(store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(9) }), store.InitiativeHeldError);
});

test("runs that add no evidence are held after the cap; progress resets the count", async () => {
  await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(0) });
  state.leaseExpiresAt = new Date(Date.now() - 1000);
  await step(1, ["a"], "Step 2");
  assert.equal(state.runsWithoutEvidence, 0);
  await step(2, ["a"], "Step 2 again");
  await step(3, ["a"], "Step 2 again");
  assert.equal(state.runsWithoutEvidence, 2);
  assert.equal(state.heldAt ?? null, null);
  await step(4, ["a", "b"], "Step 3");
  assert.equal(state.runsWithoutEvidence, 0, "progress resets");
  for (const n of [5, 6, 7]) await step(n, ["a", "b"], "Step 3 again");
  assert.match(state.holdReason, /no progress/);
  const release = events.filter((event) => event.kind === "run.released").at(-1);
  assert.equal(release.detail.control.held, "no_progress");
  assert.equal(typeof release.detail.control.elapsedSeconds, "number");
  assert.equal(release.detail.control.evidenceAdded, 0);
});

test("a user hold wins over every wake and resume clears it", async () => {
  await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(1) });
  state.leaseExpiresAt = new Date(Date.now() - 1000);
  await store.setInitiativeHold({ taskRef: "TASK-894", held: true, actor: "operator", reason: "pause for the weekend" });
  await assert.rejects(store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(2) }), store.InitiativeHeldError);
  await assert.rejects(
    store.setInitiativeHold({ taskRef: "TASK-894", held: true, actor: "operator" }),
    /reason is required/,
  );
  await store.setInitiativeHold({ taskRef: "TASK-894", held: false, actor: "operator" });
  const resumed = await store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(3) });
  assert.equal(resumed!.state.heldAt, null);
  assert.deepEqual(events.filter((e) => e.kind.startsWith("control.")).map((e) => e.kind), ["control.held", "control.resumed"]);
});

// Review findings 1 and 2 (codex, round 1).
async function deferStep(n: number, evidence: unknown[], defer: any) {
  const lease = await store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(n) });
  assert.ok(lease);
  return store.writeInitiativeCheckpoint({
    taskRef: "TASK-894",
    snapshot: { ...plan, completedEvidence: evidence },
    run: run(n),
    runId: lease.state.runId!,
    leaseToken: lease.leaseToken,
    expectedGeneration: lease.state.generation,
    defer,
  });
}

test("an approval defer rejects a deadline: it ends only on its matching ref", async () => {
  const lease = await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(1) });
  await assert.rejects(
    store.writeInitiativeCheckpoint({
      taskRef: "TASK-894", snapshot: plan, run: run(1), runId: lease!.state.runId!, leaseToken: lease!.leaseToken,
      expectedGeneration: 0, defer: { reason: "approval", ref: "approval-1", until: later(60) },
    }),
    /must be omitted for approval/,
  );
  // A stored mixed row (e.g. written before this check) still waits for the ref.
  Object.assign(state, { leaseExpiresAt: null, deferReason: "approval", deferRef: "approval-1", deferUntil: new Date(Date.now() - 1000) });
  await assert.rejects(store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(2) }), store.InitiativeDeferredError);
  assert.ok(await store.acquireInitiativeLease({ taskRef: "TASK-894", run: run(3), resolvedRef: "approval-1" }));
});

test("deferred runs that add evidence never reach the retry cap", async () => {
  await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(0) });
  state.leaseExpiresAt = new Date(Date.now() - 1000);
  const evidence: string[] = [];
  for (let n = 1; n <= store.MAX_CONSECUTIVE_DEFERS + 1; n += 1) {
    if (state.deferUntil) state.deferUntil = new Date(Date.now() - 1000);
    evidence.push(`step ${n}`);
    await deferStep(n, [...evidence], { reason: "quota", until: later(60) });
  }
  assert.equal(state.heldAt ?? null, null);
  assert.equal(state.consecutiveDefers, 0);
});

test("progress in a deferred release resets the no-progress count", async () => {
  await store.acquireInitiativeLease({ taskRef: "TASK-894", snapshot: plan, run: run(0) });
  state.leaseExpiresAt = new Date(Date.now() - 1000);
  await step(1, [], "idle");
  await step(2, [], "idle");
  assert.equal(state.runsWithoutEvidence, 2);
  await deferStep(3, ["real work"], { reason: "quota", until: later(60) });
  assert.equal(state.runsWithoutEvidence, 0);
  state.deferUntil = new Date(Date.now() - 1000);
  await step(4, ["real work"], "idle");
  assert.equal(state.runsWithoutEvidence, 1);
  assert.equal(state.heldAt ?? null, null);
});
