import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";

import { dispatchUnifiedEvent } from "../chat/useUnifiedEventStream";
import {
  TASK_CHANGED_WINDOW_EVENT, TASK_COLLECTION_QUERY_KEYS, createTaskChangeCoalescer, invalidateTaskQueries,
  applyBlockedCount, isChangedTaskDetail, taskChangedBlockedCount, taskChangedIds, TASK_HISTORY_ROOT,
} from "./taskChangedEvents";
import { BLOCKED_TASK_COUNT_QUERY_KEY, newerBlockedCount } from "./useBlockedTaskCount";
import { TASKS_GRID_QUERY_KEY } from "@/app/(app)/(dashboard)/tasks/_components/useTasksGrid";
import { TASK_HOME_QUERY_KEY } from "@/lib/taskHome";

test("home user-scoped queries refresh on fleet changes and reconnect", () => {
  const client = new QueryClient();
  const key = [...TASK_HOME_QUERY_KEY, "u1"];
  client.setQueryData(key, { ok: true });
  invalidateTaskQueries(client, new Set(["unrelated-task"]));
  assert.equal(client.getQueryState(key)?.isInvalidated, true);
  client.setQueryData(key, { ok: true });
  invalidateTaskQueries(client, null);
  assert.equal(client.getQueryState(key)?.isInvalidated, true);
  client.clear();
});

test("dispatchUnifiedEvent re-emits task_changed to the window handler", () => {
  const previousWindow = globalThis.window;
  const target = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  const events: Event[] = [];
  target.addEventListener(TASK_CHANGED_WINDOW_EVENT, (event) => events.push(event));
  try {
    dispatchUnifiedEvent(JSON.stringify({ _type: "task_changed", task_ids: ["c1"] }));
    dispatchUnifiedEvent(JSON.stringify({ _type: "task_changed", task_ids: null }));
    dispatchUnifiedEvent(JSON.stringify({ _type: "project_changed", project_ids: ["p1"] }));
    assert.equal(events.length, 3, "project_changed goes through the same handler");
    assert.deepEqual((events[2] as CustomEvent).detail, { _type: "project_changed", project_ids: ["p1"] });
    assert.deepEqual((events[0] as CustomEvent).detail, { _type: "task_changed", task_ids: ["c1"] });
    assert.deepEqual((events[1] as CustomEvent).detail, { _type: "task_changed", task_ids: null });
  } finally {
    Object.defineProperty(globalThis, "window", { configurable: true, value: previousWindow });
  }
});

test("taskChangedIds: a valid id list, otherwise null (refresh everything)", () => {
  assert.deepEqual(taskChangedIds({ task_ids: ["a", "b"] }), ["a", "b"]);
  assert.equal(taskChangedIds({ task_ids: null }), null);
  assert.equal(taskChangedIds({}), null);
  assert.equal(taskChangedIds({ task_ids: [] }), null);
  assert.equal(taskChangedIds({ task_ids: ["a", 7] }), null);
  assert.equal(taskChangedIds({ task_ids: ["a", ""] }), null);
  assert.equal(taskChangedIds({ task_ids: "a" }), null);
  assert.equal(taskChangedIds(null), null);
  // A project write is a full refresh, whatever ids it carries (TASK-1402).
  assert.equal(taskChangedIds({ _type: "project_changed", project_ids: ["p1"] }), null);
  assert.equal(taskChangedIds({ _type: "project_changed", project_ids: ["p1"], task_ids: ["a"] }), null);
});

test("isChangedTaskDetail matches by key id or by the cached row's id (shortId keys)", () => {
  const ids = new Set(["cuid-1"]);
  const q = (queryKey: unknown[], data?: unknown) => ({ queryKey, state: { data } }) as never;
  assert.equal(isChangedTaskDetail(q(["task", "cuid-1"]), ids), true);
  assert.equal(isChangedTaskDetail(q(["task", "TASK-7"], { id: "cuid-1", shortId: "TASK-7" }), ids), true);
  assert.equal(isChangedTaskDetail(q(["task", "TASK-8"], { id: "cuid-2" }), ids), false);
  // A shortId detail whose first GET is still in flight has no cached id; its
  // response may predate the write, so it must refresh (Codex r1 B2).
  assert.equal(isChangedTaskDetail(q(["task", "TASK-8"]), ids), true);
  assert.equal(isChangedTaskDetail(q(["task-reviews", "cuid-1"]), ids), false);
  assert.equal(isChangedTaskDetail(q(["task", "anything"]), null), true);
  assert.equal(isChangedTaskDetail(q(["tasks-grid"]), null), false);
});

function seededClient() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const keys: unknown[][] = [
    ...TASK_COLLECTION_QUERY_KEYS.map((k) => [...k]),
    ["tasks-fleet", "al,byte"],
    ["relay-timeline", "al,byte", "u1"],
    ["task", "cuid-1"],
    ["task", "TASK-7"],
    ["task", "cuid-2"],
    ["next-receipts", "u1"],
    ["bots"],
  ];
  const detailRow: Record<string, unknown> = { "cuid-1": { id: "cuid-1" }, "TASK-7": { id: "cuid-1" }, "cuid-2": { id: "cuid-2" } };
  for (const k of keys) client.setQueryData(k, k[0] === "task" ? detailRow[k[1] as string] : { ok: true });
  // A shortId-keyed modal whose first GET is still in flight: no cached row yet.
  client.getQueryCache().build(client, { queryKey: ["task", "TASK-9"] });
  const invalid = () => client.getQueryCache().getAll().filter((x) => x.state.isInvalidated).map((x) => JSON.stringify(x.queryKey)).sort();
  return { client, invalid };
}

test("invalidateTaskQueries: every collection view plus only the changed detail", () => {
  const { client, invalid } = seededClient();
  invalidateTaskQueries(client, new Set(["cuid-1"]));
  const got = invalid();
  for (const k of [BLOCKED_TASK_COUNT_QUERY_KEY, TASKS_GRID_QUERY_KEY, ["agent-projects-detail"], ["agent-tasks-unassigned"]]) {
    assert.ok(got.includes(JSON.stringify(k)), `expected ${JSON.stringify(k)} invalidated`);
  }
  assert.ok(got.includes(JSON.stringify(["relay-timeline", "al,byte", "u1"])));
  assert.ok(got.includes(JSON.stringify(["tasks-fleet", "al,byte"])), "fleet strip follows task writes (TASK-2107)");
  assert.ok(got.includes(JSON.stringify(["task", "cuid-1"])));
  assert.ok(got.includes(JSON.stringify(["task", "TASK-7"])), "shortId-keyed detail of a changed task");
  assert.ok(got.includes(JSON.stringify(["task", "TASK-9"])), "unloaded shortId detail may be a changed task (Codex r1 B2)");
  assert.ok(!got.includes(JSON.stringify(["task", "cuid-2"])), "unrelated detail stays cached");
  assert.ok(!got.includes(JSON.stringify(["next-receipts", "u1"])), "non-task data untouched");
  assert.ok(!got.includes(JSON.stringify(["bots"])));
});

test("invalidateTaskQueries(null) refreshes every task detail too", () => {
  const { client, invalid } = seededClient();
  invalidateTaskQueries(client, null);
  const got = invalid();
  assert.ok(got.includes(JSON.stringify(["task", "cuid-2"])));
  assert.ok(!got.includes(JSON.stringify(["bots"])));
});

function fakeTimers() {
  const queue: (() => void)[] = [];
  return {
    timers: {
      set: (fn: () => void) => { queue.push(fn); return queue.length as never; },
      clear: () => { queue.length = 0; },
    },
    fire: () => { const fns = queue.splice(0); for (const fn of fns) fn(); },
    pending: () => queue.length,
  };
}

test("coalescer batches a burst into one flush with the union of ids", () => {
  const flushed: (string[] | null)[] = [];
  const t = fakeTimers();
  const c = createTaskChangeCoalescer((ids) => flushed.push(ids ? [...ids].sort() : null), 250, t.timers);
  c.push(["a"]); c.push(["b", "a"]); c.push(["c"]);
  assert.equal(t.pending(), 1, "one timer per window");
  assert.equal(flushed.length, 0);
  t.fire();
  assert.deepEqual(flushed, [["a", "b", "c"]]);
  c.push(["d"]);
  t.fire();
  assert.deepEqual(flushed, [["a", "b", "c"], ["d"]]);
});

test("coalescer: any null in the window makes it a full refresh", () => {
  const flushed: (string[] | null)[] = [];
  const t = fakeTimers();
  const c = createTaskChangeCoalescer((ids) => flushed.push(ids ? [...ids] : null), 250, t.timers);
  c.push(["a"]); c.push(null); c.push(["b"]);
  t.fire();
  assert.deepEqual(flushed, [null]);
});

test("coalescer dispose drops the queued flush", () => {
  const flushed: unknown[] = [];
  const t = fakeTimers();
  const c = createTaskChangeCoalescer((ids) => flushed.push(ids), 250, t.timers);
  c.push(["a"]);
  c.dispose();
  t.fire();
  assert.deepEqual(flushed, []);
});

test("an open change history refreshes on its own task's change only (TASK-1534)", () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData([TASK_HISTORY_ROOT, "cuid-1"], { pages: [], pageParams: [] });
  client.setQueryData([TASK_HISTORY_ROOT, "cuid-2"], { pages: [], pageParams: [] });
  const invalidated = () => client.getQueryCache().getAll().filter((q) => q.state.isInvalidated).map((q) => q.queryKey[1]);
  invalidateTaskQueries(client, new Set(["cuid-1"]));
  assert.deepEqual(invalidated(), ["cuid-1"]);
  invalidateTaskQueries(client, null);
  assert.deepEqual(invalidated().sort(), ["cuid-1", "cuid-2"]);
});

test("TASK-3180: a stamped BLOCKED total skips the badge re-count", () => {
  assert.deepEqual(taskChangedBlockedCount({ _type: "task_changed", task_ids: ["a"], blocked_count: 2, blocked_count_at: 5 }), { count: 2, at: 5 });
  assert.deepEqual(taskChangedBlockedCount({ blocked_count: 0, blocked_count_at: 5 }), { count: 0, at: 5 });
  assert.equal(taskChangedBlockedCount({ _type: "task_changed", task_ids: ["a"], blocked_count: 2 }), null, "unstamped");
  assert.equal(taskChangedBlockedCount({ blocked_count: -1, blocked_count_at: 5 }), null);
  assert.equal(taskChangedBlockedCount({ blocked_count: "3", blocked_count_at: 5 }), null);
  const { client, invalid } = seededClient();
  invalidateTaskQueries(client, new Set(["cuid-1"]), true);
  const got = invalid();
  assert.ok(!got.includes(JSON.stringify(BLOCKED_TASK_COUNT_QUERY_KEY)), "badge already current");
  assert.ok(got.includes(JSON.stringify(TASKS_GRID_QUERY_KEY)), "other task views still refresh");
});

test("TASK-3180: an older count arriving late never overwrites a newer one (Codex r1)", () => {
  const client = new QueryClient();
  const shown = () => client.getQueryData<{ count: number }>(BLOCKED_TASK_COUNT_QUERY_KEY)?.count;
  assert.equal(applyBlockedCount(client, { count: 0, at: 200 }), true, "B's newer read published first");
  assert.equal(applyBlockedCount(client, { count: 1, at: 100 }), false, "A's older read arrives late and is dropped");
  assert.equal(shown(), 0);
  assert.equal(applyBlockedCount(client, { count: 2, at: 300 }), true);
  assert.equal(shown(), 2);
});

test("TASK-3180: HTTP re-count and streamed counts order by stamp both ways (Codex r2, Loopy r1)", () => {
  // In-flight GET read 1 at t=100; the event's 0 at t=200 lands first; the GET resolving must not win.
  assert.deepEqual(newerBlockedCount({ count: 0, at: 200 }, { count: 1, at: 100 }), { count: 0, at: 200 });
  // A fresher GET (t=300) beats a delayed event (t=250).
  const client = new QueryClient();
  client.setQueryData(BLOCKED_TASK_COUNT_QUERY_KEY, newerBlockedCount(undefined, { count: 3, at: 300 }));
  assert.equal(applyBlockedCount(client, { count: 9, at: 250 }), false);
  assert.equal(client.getQueryData<{ count: number }>(BLOCKED_TASK_COUNT_QUERY_KEY)?.count, 3);
});

test("TASK-3180: a delayed older event neither cancels nor beats a fresher in-flight recount (Codex r3)", async () => {
  const client = new QueryClient();
  client.setQueryData(BLOCKED_TASK_COUNT_QUERY_KEY, { count: 2, at: 100 });
  let resolveRead!: (v: { count: number; at: number }) => void;
  const fetching = client.fetchQuery({
    queryKey: BLOCKED_TASK_COUNT_QUERY_KEY,
    staleTime: 0,
    queryFn: async () => {
      const read = await new Promise<{ count: number; at: number }>((r) => { resolveRead = r; });
      return newerBlockedCount(client.getQueryData(BLOCKED_TASK_COUNT_QUERY_KEY), read);
    },
  });
  assert.equal(applyBlockedCount(client, { count: 1, at: 200 }), true, "queued event applies over the cache");
  resolveRead({ count: 0, at: 300 });
  await fetching;
  assert.deepEqual(client.getQueryData(BLOCKED_TASK_COUNT_QUERY_KEY), { count: 0, at: 300 }, "fresher recount wins");
});
