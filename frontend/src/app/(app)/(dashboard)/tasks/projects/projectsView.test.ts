import assert from "node:assert/strict";
import test, { mock } from "node:test";

test("unassigned query requests the whole unassigned set, not the server's 50-row default", async () => {
  const { agentsApi } = await import("@/app/tasks/api");
  const spy = mock.method(agentsApi, "listTasks", async () => ({ tasks: [], total: 0 }));
  const { UNASSIGNED_QUERY, UNASSIGNED_LIMIT } = await import("./projectsView");
  await UNASSIGNED_QUERY.queryFn();
  const filters = spy.mock.calls[0].arguments[0] as { projectId?: string; limit?: number };
  assert.equal(filters.projectId, "none");
  assert.equal(filters.limit, UNASSIGNED_LIMIT);
  assert.ok(UNASSIGNED_LIMIT > 50);
  spy.mock.restore();
});

test("unassigned heading shows the true total when rows were cut", async () => {
  const { unassignedHeading } = await import("./projectsView");
  assert.equal(unassignedHeading(3, 10, 10), "Unassigned Tasks (3)");
  assert.equal(unassignedHeading(3, 10, undefined), "Unassigned Tasks (3)");
  assert.equal(unassignedHeading(40, 1000, 1200), "Unassigned Tasks (40, first 1000 of 1200 loaded)");
});
