// The SQL itself is covered against PostgreSQL in taskGridRows.pg.test.ts.
import assert from "node:assert/strict";
import test from "node:test";
import { gridRowOf } from "./taskGridRows";

const at = new Date(0);
const row = (over: Record<string, unknown> = {}) => ({
  id: "t1", shortId: "TASK-7", projectId: "p1",
  projectName: "Proj", projectColor: "#fff", projectIcon: "x", projectBotId: "alpha", projectCreatedAt: at, projectUpdatedAt: at,
  ...over,
}) as unknown as Parameters<typeof gridRowOf>[0];

test("a grid row nests its slim project in place of the joined columns", () => {
  assert.deepEqual(gridRowOf(row()), {
    id: "t1", shortId: "TASK-7", projectId: "p1",
    project: { id: "p1", name: "Proj", color: "#fff", icon: "x", agentBotId: "alpha", createdAt: at, updatedAt: at },
  });
});

test("a task without a project has none", () => {
  const none = { projectId: null, projectName: null, projectColor: null, projectIcon: null, projectBotId: null, projectCreatedAt: null, projectUpdatedAt: null };
  assert.deepEqual(gridRowOf(row(none)), { id: "t1", shortId: "TASK-7", projectId: null, project: null });
});
