import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { invalidateTaskQueries } from "@/app/tasks/taskChangedEvents";
import { TASKS_GRID_QUERY, TASKS_GRID_QUERY_KEY, textMatchState } from "./useTasksGrid";

const hits = new Set(["a"]);

test("short queries don't use the full-text lookup", () => {
  assert.deepEqual(textMatchState("x", "x", undefined, false), { matches: undefined, state: "off" });
});

test("matches belong only to the exact current query (TASK-1346)", () => {
  // Typed "beta" while the debounced lookup is still "alpha": alpha's hits must not count.
  assert.deepEqual(textMatchState("beta", "alpha", hits, false), { matches: undefined, state: "pending" });
  assert.deepEqual(textMatchState("beta", "beta", undefined, false), { matches: undefined, state: "pending" });
  assert.deepEqual(textMatchState("beta", "beta", hits, false), { matches: hits, state: "ready" });
});

test("a failed lookup reports error instead of looking complete", () => {
  assert.deepEqual(textMatchState("beta", "beta", undefined, true), { matches: undefined, state: "error" });
});

test("a failed refresh of a cached search still reports error, keeping the last matches", () => {
  assert.deepEqual(textMatchState("beta", "beta", hits, true), { matches: hits, state: "error" });
});

test("TASK-4362: reopening a page reuses the loaded tasks; after a reconnect it reads them again", async () => {
  const fetched = mock.method(globalThis, "fetch", async () => Response.json({ tasks: [], total: 0, at: 1 }));
  const client = new QueryClient();
  const open = () => new QueryObserver(client, TASKS_GRID_QUERY).subscribe(() => {});
  try {
    client.setQueryData(TASKS_GRID_QUERY_KEY, { tasks: [], total: 0, at: 0 }, { updatedAt: Date.now() - 60 * 60_000 });
    open()();
    assert.equal(fetched.mock.callCount(), 0);
    invalidateTaskQueries(client, null);
    open()();
    assert.equal(fetched.mock.callCount(), 1);
  } finally {
    fetched.mock.restore();
    client.clear();
  }
});
