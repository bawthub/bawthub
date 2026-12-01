import assert from "node:assert/strict";
import test from "node:test";
import { readTaskCounts } from "./taskCounts";

test("counts use one database aggregation, not task rows or a paginated list", async () => {
  const queries: unknown[] = [];
  const db = {
    agentTask: {
      groupBy: async (query: unknown) => {
        queries.push(query);
        return [
          { agentBotId: "bot-a", status: "IN_PROGRESS", _count: { _all: 2 } },
          { agentBotId: "bot-a", status: "WAITING", _count: { _all: 3 } },
          { agentBotId: "bot-a", status: "COMPLETED", _count: { _all: 71 } },
          { agentBotId: "bot-b", status: "QUEUED", _count: { _all: 4 } },
        ];
      },
      findMany: () => { throw new Error("must not read task rows"); },
      count: () => { throw new Error("must not issue per-bot counts"); },
    },
  };
  const result = await readTaskCounts(db as unknown as Parameters<typeof readTaskCounts>[0]);
  assert.deepEqual(result, {
    "bot-a": { IN_PROGRESS: 2, WAITING: 3, COMPLETED: 71 },
    "bot-b": { QUEUED: 4 },
  });
  assert.deepEqual(queries, [{
    by: ["agentBotId", "status"],
    where: { agentBotId: { not: null }, status: { not: "DELETED" } },
    _count: { _all: true },
  }]);
});

test("empty counts return an object; bot IDs remain literal dictionary keys", async () => {
  const groups: Array<{ agentBotId: string | null; status: string; _count: { _all: number } }> = [];
  const db = { agentTask: { groupBy: async () => groups } };
  const read = () => readTaskCounts(db as unknown as Parameters<typeof readTaskCounts>[0]);
  assert.deepEqual(await read(), {});
  groups.push(
    { agentBotId: "__proto__", status: "REVIEW", _count: { _all: 1 } },
    { agentBotId: "constructor", status: "QUEUED", _count: { _all: 2 } },
    { agentBotId: null, status: "QUEUED", _count: { _all: 5 } },
  );
  assert.equal(JSON.stringify(await read()), '{"__proto__":{"REVIEW":1},"constructor":{"QUEUED":2}}');
});
