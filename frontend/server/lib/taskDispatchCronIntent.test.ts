import assert from "node:assert/strict";
import test, { before, mock } from "node:test";

const rows: Array<Record<string, unknown>> = [];
let failPersistence = false;
let record: typeof import("./taskDispatchDelivery").recordCronAdmissionIntent;

before(async () => {
  mock.module("./prisma", { namedExports: { prisma: {
    agentActivity: { create: async ({ data }: { data: Record<string, unknown> }) => {
      if (failPersistence) throw new Error("activity database unavailable");
      rows.push(data);
      return data;
    } },
  } } });
  ({ recordCronAdmissionIntent: record } = await import("./taskDispatchDelivery"));
});

test("cron persists a unique exact ordinary admission key before returning it", async () => {
  rows.length = 0;
  const id = await record({ mode: "dispatch", botId: "snark", userId: "cron-project-manager",
    taskId: "task-1", taskIds: ["task-1"] });
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].taskId, "task-1");
  assert.deepEqual(rows[0].meta, {
    mode: "dispatch", botId: "snark", userId: "cron-project-manager",
    taskIds: ["task-1"], triggerMessageId: id, idempotencyKey: id,
  });
  const second = await record({ mode: "planning", botId: "snark", userId: "cron-project-manager",
    projectId: "project-1", taskIds: ["task-1", "task-2"] });
  assert.notEqual(second, id);
  assert.equal(rows[1].projectId, "project-1");
  assert.deepEqual((rows[1].meta as { taskIds: string[] }).taskIds, ["task-1", "task-2"]);
});

test("cron cannot proceed to POST when identity persistence fails", async () => {
  failPersistence = true;
  try {
    await assert.rejects(record({ mode: "dispatch", botId: "snark", userId: "cron-project-manager",
      taskId: "task-1", taskIds: ["task-1"] }), /activity database unavailable/);
  } finally { failPersistence = false; }
});
