import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";
import type { Hono } from "hono";
import type { AppEnv } from "../lib/env";

// TASK-1313: the batch step PATCH must reject the whole batch before any write
// when one row is malformed. It used to drop id-less rows, then persist the rest.
const writes: Array<{ taskId: string; updates: unknown[] }> = [];
/** The actors of the write runs the route started. */
const runActors: unknown[] = [];

let app: Hono<AppEnv>;

before(async () => {
  mock.module("../lib/taskLookup", {
    namedExports: {
      resolveTaskId: async (id: string) => (id === "TASK-1" ? "task-1" : null),
      taskWhere: (id: string) => ({ id }),
    },
  });
  // Keep the real exports (other modules hook into the handler on import) and
  // replace only the write: a fake ctx records the batch the route hands it.
  // The write audits it in its own transaction (taskWrites/steps.ts).
  const realHandler = await import("../lib/taskWrites/handler");
  mock.module("../lib/taskWrites/handler", {
    namedExports: {
      ...realHandler,
      TaskUpdateHandler: {
        run: async (actor: unknown, fn: (ctx: unknown) => Promise<unknown>) => {
          runActors.push(actor);
          return fn({
            updateSteps: async (taskId: string, updates: unknown[]) => {
              writes.push({ taskId, updates });
              return [];
            },
          });
        },
      },
    },
  });
  mock.module("../lib/agentActivity", {
    namedExports: { resolveActor: () => ({ actorType: "user", actorId: "test" }) },
  });
  const { Hono } = await import("hono");
  const { taskRoutes } = await import("./tasks");
  app = new Hono<AppEnv>();
  app.route("/", taskRoutes);
});

beforeEach(() => {
  writes.length = 0;
  runActors.length = 0;
});

function patchSteps(body: unknown) {
  return app.request("/api/tasks/tasks/TASK-1/steps", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("a malformed row rejects the batch with no partial write", async () => {
  const cases: Array<[unknown[], string]> = [
    [[{ stepId: "existing", status: "RUNNING" }, { status: "DONE" }], "updates[1] needs a stepId"],
    [[{ stepId: "existing", status: "RUNNING" }, { stepId: "s2", status: "DONE" }],
      "updates[1].status must be one of: PENDING, RUNNING, COMPLETED, FAILED, SKIPPED"],
    [[{ stepId: "existing", status: "RUNNING" }, null], "updates[1] must be an object"],
  ];
  for (const [updates, error] of cases) {
    const response = await patchSteps({ updates });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error });
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(runActors, []);
});

test("a fully valid batch is written once", async () => {
  const response = await patchSteps({
    updates: [
      { stepId: "s1", status: "RUNNING" },
      { step_id: "s2", status: "COMPLETED", output: "done" },
    ],
  });
  assert.equal(response.status, 200);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].taskId, "task-1");
  assert.deepEqual(
    writes[0].updates.map((u) => {
      const { stepId, status, output } = u as Record<string, unknown>;
      return { stepId, status, output };
    }),
    [
      { stepId: "s1", status: "RUNNING", output: undefined },
      { stepId: "s2", status: "COMPLETED", output: "done" },
    ],
  );
  assert.deepEqual(runActors, [{ actorType: "user", actorId: "test" }], "one write, as the request actor");
});
