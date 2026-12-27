/** TASK-2700: the chain check records task_chain.* activity on a card with the service token only. */
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import type { ServiceCaller } from "../lib/identity/serviceCaller";

const created: Array<Record<string, unknown>> = [];
const published: string[][] = [];
let setServiceCaller: (c: any, caller: ServiceCaller) => void;
let taskRoutes: Hono<AppEnv>;

before(async () => {
  const realStore = await import("../lib/taskStore");
  mock.module("../lib/taskStore", {
    namedExports: {
      ...realStore,
      getTaskDeleteState: async (ref: string) => ref === "TASK-7"
        ? { id: "task-uuid", shortId: 7, title: "t", projectId: "proj-1", status: "IN_PROGRESS" }
        : null,
    },
  });
  const realPublish = await import("../lib/taskWrites/publish");
  mock.module("../lib/taskWrites/publish", {
    namedExports: { ...realPublish, publishTaskChanged: async (ids: Set<string>) => { published.push([...ids]); } },
  });
  const realPrisma = await import("../lib/prisma");
  const tx = {
    agentActivity: { create: async ({ data }: { data: Record<string, unknown> }) => { created.push(data); return data; } },
    $executeRaw: async () => 0,
    $queryRaw: async () => [{ n: 0, at: 1 }],
  };
  mock.module("../lib/prisma", {
    namedExports: {
      ...realPrisma,
      prisma: { ...tx, $transaction: async (run: (db: typeof tx) => Promise<unknown>) => run(tx) },
    },
  });
  ({ setServiceCaller } = await import("../lib/identity/serviceCaller"));
  ({ taskRoutes } = await import("./tasks"));
});

function appAs(caller: ServiceCaller | null) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (caller) setServiceCaller(c, caller);
    await next();
  });
  app.route("/", taskRoutes);
  return app;
}

const post = (app: Hono<AppEnv>, ref: string, body: unknown) => app.request(`/api/tasks/tasks/${ref}/activity`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

const SERVICE: ServiceCaller = { kind: "service", verified: true };

test("the service records a chain activity as the system task-chain actor", async () => {
  created.length = 0;
  published.length = 0;
  const res = await post(appAs(SERVICE), "TASK-7", { type: "task_chain.break", meta: { missing: "next event" } });
  assert.equal(res.status, 201);
  assert.deepEqual(created, [{
    type: "task_chain.break", actorType: "system", actorId: "task-chain",
    taskId: "task-uuid", projectId: "proj-1", meta: { missing: "next event" },
  }]);
  assert.deepEqual(published, [["task-uuid"]], "open task pages count it");
});

test("with sessions off the checker's verified task-chain cron attribution may write", async () => {
  created.length = 0;
  const res = await post(appAs({ kind: "cron", job: "task-chain", verified: true }), "TASK-7",
    { type: "task_chain.event_wake", meta: { kind: "release" } });
  assert.equal(res.status, 201);
  assert.equal(created.length, 1);
});

test("bots, people and unverified callers can't write chain activity", async () => {
  created.length = 0;
  for (const caller of [null, { kind: "bot", botId: "sample-bot", verified: true } as ServiceCaller,
    { kind: "cron", job: "pm", verified: false } as ServiceCaller,
    { kind: "cron", job: "pm", verified: true } as ServiceCaller,
    { kind: "cron", job: "task-chain", verified: false } as ServiceCaller]) {
    assert.equal((await post(appAs(caller), "TASK-7", { type: "task_chain.break" })).status, 403);
  }
  assert.equal(created.length, 0);
});

test("chain activity reads plainly in the card history", async () => {
  const { describeTaskEvent } = await import("../../src/lib/taskChangeLabels");
  assert.equal(describeTaskEvent({ type: "task_chain.break", meta: { owner: "sample-bot" } } as any), "No next event; woke sample-bot");
  assert.equal(describeTaskEvent({ type: "task_chain.escalated", meta: { escalated_to: "lead-bot" } } as any),
    "Still no next event; escalated to lead-bot");
  assert.equal(describeTaskEvent({ type: "task_chain.event_wake", meta: { kind: "release" } } as any), "Woken by a release");
});

test("only task_chain types, bounded meta and existing cards are accepted", async () => {
  created.length = 0;
  const app = appAs(SERVICE);
  assert.equal((await post(app, "TASK-7", { type: "task.status_changed" })).status, 400);
  assert.equal((await post(app, "TASK-7", { type: "task_chain.break", meta: { big: "x".repeat(5000) } })).status, 400);
  assert.equal((await post(app, "TASK-404", { type: "task_chain.break" })).status, 404);
  assert.equal(created.length, 0);
});
