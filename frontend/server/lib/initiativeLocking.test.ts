// TASK-894 review finding 3: acquire and hold must serialize on the same row
// lock. The fake models FOR UPDATE as a per-row mutex held until the
// transaction ends, so an interleaving that only a shared lock prevents shows up.
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";

let state: any = null;
const writes: string[] = [];
let pauseAfterRead: (() => Promise<void>) | null = null;
const locks = new Map<string, Promise<void>>();

function makeTx(held: Array<() => void>) {
  return {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const table = /FROM "(\w+)"/.exec(strings.join("?"))![1];
      const key = `${table}:${String(values[0])}`;
      while (locks.has(key)) await locks.get(key);
      let release!: () => void;
      locks.set(key, new Promise<void>((resolve) => { release = resolve; }));
      held.push(() => { locks.delete(key); release(); });
      return [{ id: values[0] }];
    },
    agentInitiativeState: {
      findUnique: async () => {
        const snapshot = state && { ...state };
        if (pauseAfterRead) {
          const pause = pauseAfterRead;
          pauseAfterRead = null;
          await pause();
        }
        return snapshot;
      },
      update: async ({ data }: any) => {
        writes.push(data.leaseTokenHash !== undefined ? "acquire" : data.heldAt !== undefined ? "hold" : "other");
        state = { ...state, ...data };
        return state;
      },
      create: async ({ data }: any) => (state = { ...data }),
    },
    agentInitiativeEvent: { create: async ({ data }: any) => data },
  };
}

const prismaFake: any = {
  $transaction: async (run: (tx: any) => Promise<unknown>) => {
    const held: Array<() => void> = [];
    try {
      return await run(makeTx(held));
    } finally {
      for (const release of held.reverse()) release();
    }
  },
};

let store: typeof import("./initiativeStore");

before(async () => {
  mock.module("./prisma", { namedExports: { prisma: prismaFake } });
  mock.module("./taskLookup", { namedExports: { resolveTaskId: async () => "task-1" } });
  store = await import("./initiativeStore");
});

test("a hold issued while acquire is deciding waits for it, so acquire never leases on a stale unheld read", async () => {
  state = {
    taskId: "task-1", mandateVersion: "v1", objective: "o", acceptanceCriteria: "a", currentTaskRef: "TASK-894",
    nextAction: "n", completedEvidence: [], generation: 3, leaseExpiresAt: null, heldAt: null,
    deferReason: null, consecutiveDefers: 0, runsWithoutEvidence: 0, runStartEvidenceCount: 0,
  };
  writes.length = 0;
  let reached!: () => void;
  const readDone = new Promise<void>((resolve) => { reached = resolve; });
  let unblock!: () => void;
  pauseAfterRead = async () => {
    reached();
    await new Promise<void>((resolve) => { unblock = resolve; });
  };
  const acquire = store.acquireInitiativeLease({
    taskRef: "TASK-894",
    run: { sessionId: "s", turnId: null, triggerMessageId: "m", botId: "vex" },
  });
  await readDone;
  const hold = store.setInitiativeHold({ taskRef: "TASK-894", held: true, actor: "operator", reason: "pause" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(writes, [], "hold must not write while acquire holds the task lock");
  unblock();
  await Promise.all([acquire, hold]);
  assert.deepEqual(writes, ["acquire", "hold"]);
  assert.ok(state.heldAt, "the hold lands after the acquire and stops the next wake");
});
