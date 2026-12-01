import assert from "node:assert/strict";
import { test } from "node:test";
import { loadInspectionTasks } from "./inspectionTasks";

test("scopes the task projection to the granted user and assigned bot", async () => {
  const rows = [{ shortId: "TASK-1", title: "Fixture task", status: "IN_PROGRESS", priority: "MEDIUM" }];
  const findMany = async (query: unknown) => {
    assert.deepEqual(query, {
      where: {
        agentBotId: "fixture-bot",
        archivedAt: null,
        status: { not: "DELETED" },
        taskSessions: {
          some: {
            userId: "fixture-user",
            botId: "fixture-bot",
            identity: { userId: "fixture-user", botId: "fixture-bot" },
          },
        },
      },
      select: { shortId: true, title: true, status: true, priority: true },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: 20,
    });
    return rows;
  };
  const db = { agentTask: { findMany } } as unknown as Parameters<typeof loadInspectionTasks>[0];
  assert.deepEqual(await loadInspectionTasks(db, { userId: "fixture-user", botId: "fixture-bot" }), rows);
});

test("does not query tasks for a missing user or bot", async () => {
  const findMany = () => assert.fail("a partial principal must not query tasks");
  const db = { agentTask: { findMany } } as unknown as Parameters<typeof loadInspectionTasks>[0];
  assert.deepEqual(await loadInspectionTasks(db, { userId: "", botId: "fixture-bot" }), []);
  assert.deepEqual(await loadInspectionTasks(db, { userId: "fixture-user", botId: "" }), []);
});
