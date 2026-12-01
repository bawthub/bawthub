import assert from "node:assert/strict";
import test, { after, before, beforeEach, mock } from "node:test";
import type { TaskDispatchDeliveryReceipt } from "./taskDispatchDelivery";

type Row = { id: string; taskId: string; type: string; meta: TaskDispatchDeliveryReceipt };
type Task = { id: string; shortId: string; title: string; status: string; agentBotId: string | null; response?: string | null; focusRank?: number | null };
type MetaWhere = { id: string; taskId: string; AND: Array<{ meta: { path: string[]; equals: string } }> };

const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; });
let rows: Row[] = [];
let tasks = new Map<string, Task>();
let fetches = 0;
const guarded = new Set<string>();
const db = {
  agentTask: {
    // The rollback is conditional: the handler checks its guard under the row
    // lock, and only a task that passed it may be written.
    findFirst: async ({ where }: { where: { id: string; status: string; agentBotId: string } }) => {
      const task = tasks.get(where.id);
      if (!task || task.status !== where.status || task.agentBotId !== where.agentBotId) return null;
      guarded.add(where.id); return { id: where.id };
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<Task> }) => {
      if (!guarded.delete(where.id)) throw new Error("rollback must be conditional, never an unconditional update");
      const task = tasks.get(where.id)!;
      Object.assign(task, data); return task;
    },
    findUnique: async ({ where }: { where: { id: string } }) => tasks.get(where.id) ?? null,
  },
  agentActivity: {
    create: async ({ data }: { data: Omit<Row, "id"> }) => {
      const row = { ...data, id: `receipt-${rows.length}` }; rows.push(row); return row;
    },
    findFirst: async ({ where }: { where: { taskId: string; type: string } }) =>
      rows.filter((r) => r.taskId === where.taskId && r.type === where.type).at(-1) ?? null,
    updateMany: async ({ where, data }: { where: MetaWhere; data: { meta: TaskDispatchDeliveryReceipt } }) => {
      const row = rows.find((r) => r.id === where.id && r.taskId === where.taskId);
      if (!row || !where.AND.every((c) => (row.meta as unknown as Record<string, string>)[c.meta.path[0]] === c.meta.equals)) return { count: 0 };
      row.meta = data.meta; return { count: 1 };
    },
  },
  // The status write's row lock (TASK-1380).
  $queryRaw: async (_sql: TemplateStringsArray, id: string) => {
    const task = tasks.get(id);
    return task ? [{ focusRank: task.focusRank ?? null, archivedAt: null, projectId: null }] : [];
  },
  $transaction: async <T>(fn: (tx: never) => Promise<T>): Promise<T> => fn(db as never),
  botReplyNotification: { upsert: async () => ({}) },
};
let record: typeof import("./taskDispatchDelivery").recordQueuedTaskDispatch;
let reconcile: typeof import("./taskDispatchDelivery").reconcileTaskDispatchDelivery;
before(async () => {
  mock.module("./prisma", { namedExports: { prisma: db } });
  mock.module("./llmUrl", { namedExports: { resolveLlmUrl: async () => "http://llm.test" } });
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {} } });
  ({ recordQueuedTaskDispatch: record, reconcileTaskDispatchDelivery: reconcile } = await import("./taskDispatchDelivery"));
});

const receipt: TaskDispatchDeliveryReceipt = {
  deliveryId: "delivery-1", triggerMessageId: "message-1", botId: "snark", userId: "operator", status: "queued",
};
let delivery: Record<string, unknown>;
beforeEach(() => {
  rows = []; tasks = new Map(); fetches = 0; guarded.clear();
  delivery = {
    delivery_id: "delivery-1", user_message_id: "message-1", target_bot_id: "snark",
    author: { entity_type: "user", entity_id: "operator" }, status: "DELIVERED",
  };
  globalThis.fetch = async (url) => {
    fetches++;
    assert.equal(String(url), "http://llm.test/v1/inter-bot-deliveries/delivery-1");
    return new Response(JSON.stringify(delivery), { status: 200 });
  };
});
const seed = (status: string, agentBotId: string | null = "snark") =>
  tasks.set("task-1", { id: "task-1", shortId: "TASK-1", title: "t", status, agentBotId, response: null });

test("queued task dispatch persists and only exact terminal status settles it", async () => {
  seed("IN_PROGRESS");
  delivery.user_message_id = "other";
  await record("task-1", { ...receipt, origin: "manual" });
  assert.deepEqual(await reconcile("task-2"), null, "unrelated task cannot see the receipt");
  assert.equal((await reconcile("task-1"))?.status, "queued", "wrong trigger cannot settle receipt");
  delivery.user_message_id = "message-1";
  assert.equal((await reconcile("task-1"))?.status, "delivered");
  assert.equal(rows[0].meta.status, "delivered");
  assert.equal((await reconcile("task-1"))?.status, "delivered");
  assert.equal(fetches, 2, "a terminal receipt is not fetched again");
  assert.equal(tasks.get("task-1")?.status, "IN_PROGRESS", "delivery completion cannot assert task completion");
});

test("a dead delivery undoes exactly the claim its origin made", async () => {
  const cases: Array<[TaskDispatchDeliveryReceipt["origin"], string, Partial<Task>]> = [
    ["manual", "IN_PROGRESS", { status: "FAILED", agentBotId: "snark", response: "Dispatch delivery failed: Bridge stopped" }],
    ["cron-dispatch", "IN_PROGRESS", { status: "QUEUED", agentBotId: null }],
    ["cron-planning", "PLANNING", { status: "QUEUED", agentBotId: "snark" }],
  ];
  for (const [origin, claimed, expected] of cases) {
    rows = [];
    seed(claimed);
    delivery.status = "FAILED"; delivery.last_error = "Bridge stopped";
    await record("task-1", { ...receipt, origin });
    assert.equal((await reconcile("task-1"))?.status, "failed");
    const task = tasks.get("task-1")!;
    assert.deepEqual({ status: task.status, agentBotId: task.agentBotId, ...(expected.response ? { response: task.response } : {}) }, expected, origin);
  }
});

test("rollback never overwrites agent progress, another bot's claim, or a legacy receipt", async () => {
  delivery.status = "CANCELLED";
  for (const [status, bot, origin] of [
    ["REVIEW", "snark", "manual"], ["IN_PROGRESS", "loopy", "cron-dispatch"], ["IN_PROGRESS", "snark", undefined],
  ] as const) {
    rows = [];
    seed(status, bot);
    await record("task-1", { ...receipt, ...(origin ? { origin } : {}) });
    assert.equal((await reconcile("task-1"))?.status, "cancelled", "receipt still settles");
    assert.equal(tasks.get("task-1")?.status, status);
    assert.equal(tasks.get("task-1")?.agentBotId, bot);
  }
});

test("a second reconciler cannot re-apply the rollback", async () => {
  seed("IN_PROGRESS");
  delivery.status = "FAILED";
  await record("task-1", { ...receipt, origin: "cron-dispatch" });
  await reconcile("task-1");
  seed("IN_PROGRESS"); // re-dispatched by the next cron run
  assert.equal((await reconcile("task-1"))?.status, "failed");
  assert.equal(tasks.get("task-1")?.status, "IN_PROGRESS", "settled receipt never releases a later claim");
});

test("a dead manual delivery that fails a focused task audits the rank it cleared, as task dispatch", async () => {
  const focusRows = () => rows.filter((r) => r.type === "task.focus_changed") as unknown as Array<Record<string, unknown>>;
  delivery.status = "FAILED"; delivery.last_error = "Bridge stopped";
  for (const [origin, status, audited] of [
    ["manual", "IN_PROGRESS", true],
    ["cron-dispatch", "IN_PROGRESS", false], // back to QUEUED: still focused
    ["manual", "REVIEW", false], // the guard missed: nothing written, nothing audited
  ] as const) {
    rows = [];
    seed(status);
    tasks.get("task-1")!.focusRank = 3;
    await record("task-1", { ...receipt, origin });
    await reconcile("task-1");
    assert.deepEqual(focusRows().map(({ actorType, actorId, taskId, meta }) => ({ actorType, actorId, taskId, meta })), audited
      ? [{ actorType: "system", actorId: "task-dispatch", taskId: "task-1", meta: { from: 3, to: null, reason: "finished", status: "FAILED" } }]
      : [], `${origin} from ${status}`);
  }
});
