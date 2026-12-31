import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";

import { dispatchUnifiedEvent } from "../chat/useUnifiedEventStream";
import { TASK_COLLECTION_QUERY_KEYS, createTaskChangeCoalescer, invalidateTaskQueries, applyBlockedCount, applyDispatchDelivery, isChangedTaskDetail, taskChangedBlockedCount, taskChangedIds, taskChangedRows, TASK_HISTORY_ROOT } from "./taskChangedEvents";
import { BLOCKED_TASK_COUNT_QUERY_KEY, newerBlockedCount } from "./useBlockedTaskCount";
import {
  TASKS_GRID_QUERY_KEY, TASKS_TEXT_QUERY_KEY, applyGridChanges, reconcileGrid, type AllTasksRow, type TasksGrid,
} from "@/app/(app)/(dashboard)/tasks/_components/useTasksGrid";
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
  target.addEventListener("app:task-changed", (event) => events.push(event));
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
  for (const k of [BLOCKED_TASK_COUNT_QUERY_KEY, TASKS_GRID_QUERY_KEY]) {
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
  client.setQueryData(["agent-projects"], []);
  invalidateTaskQueries(client, new Set(["cuid-1"]));
  assert.ok(!invalid().includes(JSON.stringify(["agent-projects"])), "a task edit leaves the project list alone");
  invalidateTaskQueries(client, null);
  const got = invalid();
  assert.ok(got.includes(JSON.stringify(["agent-projects"])));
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
  invalidateTaskQueries(client, new Set(["cuid-1"]), { blockedCount: true });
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

test("TASK-3976: an open card's start line follows its own delivery, and never goes back", () => {
  const client = new QueryClient();
  const card = (deliveryId: string) => ({ id: `id-${deliveryId}`, shortId: `TASK-${deliveryId}`, dispatchDelivery: { deliveryId, botId: "b", status: "queued" } });
  client.setQueryData(["task", "TASK-1"], card("1"));
  client.setQueryData(["task", "id-2"], card("2"));
  const status = (key: string) => client.getQueryData<ReturnType<typeof card>>(["task", key])?.dispatchDelivery.status;
  const send = (delivery_id: string, state: string) => applyDispatchDelivery(client, { delivery_id, status: state, task_id: `TASK-${delivery_id}` });

  send("1", "DISPATCHING");
  assert.equal(status("TASK-1"), "started");
  assert.equal(status("id-2"), "queued", "another card's delivery is not this one's");
  send("1", "DELIVERED");
  send("1", "DISPATCHING");
  assert.equal(status("TASK-1"), "delivered");
  assert.equal(client.getQueryState(["task", "TASK-1"])?.isInvalidated, false, "no refetch");

  send("2", "FAILED");
  assert.equal(client.getQueryState(["task", "id-2"])?.isInvalidated, true, "the read releases the claim");
  applyDispatchDelivery(client, null);
  client.clear();
});

test("TASK-3976: a card read that predates the start is read again", async () => {
  const client = new QueryClient();
  const key = ["task", "TASK-1"];
  client.setQueryData(key, { id: "c1", shortId: "TASK-1", dispatchDelivery: null });
  const reads: Array<(status: string) => void> = [];
  const { QueryObserver } = await import("@tanstack/react-query");
  const stop = new QueryObserver(client, {
    queryKey: key, staleTime: Infinity,
    queryFn: () => new Promise((resolve) => reads.push((status) => resolve({ id: "c1", shortId: "TASK-1", dispatchDelivery: { deliveryId: "d1", botId: "b", status } }))),
  }).subscribe(() => {});
  void client.invalidateQueries({ queryKey: key });
  assert.equal(reads.length, 1);
  applyDispatchDelivery(client, { delivery_id: "d1", status: "DISPATCHING", task_id: "TASK-1" });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(reads.length, 2);
  reads[1]("started");
  reads[0]("queued");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(client.getQueryData<{ dispatchDelivery: { status: string } }>(key)?.dispatchDelivery.status, "started");
  stop();
  client.clear();
});

const gridRow = (id: string, updatedAt: string, title = id) => ({ id, updatedAt, title }) as unknown as AllTasksRow;
const titles = (grid: TasksGrid | undefined) => grid?.tasks.map((t) => t.title);

test("TASK-3987: rows on the event keep the grid; only an open text search asks again", () => {
  const change = taskChangedRows({ _type: "task_changed", task_ids: ["a"], rows: [gridRow("a", "3")], blocked_count: 0, blocked_count_at: 5 });
  assert.deepEqual([change?.ids, change?.at], [["a"], 5]);
  assert.equal(taskChangedRows({ _type: "task_changed", task_ids: ["a"], blocked_count: 0, blocked_count_at: 5 }), null, "no rows");
  assert.equal(taskChangedRows({ _type: "task_changed", task_ids: null, rows: [], blocked_count_at: 5 }), null);
  assert.equal(taskChangedRows({ _type: "task_changed", task_ids: ["a"], rows: [] }), null, "unstamped");

  const { client, invalid } = seededClient();
  client.setQueryData([...TASKS_TEXT_QUERY_KEY, "words"], new Set());
  invalidateTaskQueries(client, new Set(["cuid-1"]), { gridRows: true });
  assert.ok(!invalid().includes(JSON.stringify(TASKS_GRID_QUERY_KEY)));
  assert.ok(invalid().includes(JSON.stringify([...TASKS_TEXT_QUERY_KEY, "words"])));
  assert.ok(invalid().includes(JSON.stringify(["tasks-fleet", "al,byte"])));
});

test("TASK-3987: streamed rows replace, add and remove cards, newest update first", () => {
  const client = new QueryClient();
  applyGridChanges(client, [{ ids: ["z"], rows: [gridRow("z", "9")], at: 1 }]);
  assert.equal(client.getQueryData(TASKS_GRID_QUERY_KEY), undefined, "nothing loaded, nothing invented");
  client.setQueryData<TasksGrid>(TASKS_GRID_QUERY_KEY, { tasks: [gridRow("b", "2"), gridRow("a", "1"), gridRow("gone", "0")], total: 3, at: 10 });
  applyGridChanges(client, [{ ids: ["a", "new", "gone"], rows: [gridRow("a", "4", "a edited"), gridRow("new", "3")], at: 20 }]);
  const grid = client.getQueryData<TasksGrid>(TASKS_GRID_QUERY_KEY);
  assert.deepEqual(titles(grid), ["a edited", "new", "b"]);
  assert.equal(grid?.total, 3);
});

test("TASK-4931: a row from a server without labels keeps the card's own", () => {
  const client = new QueryClient();
  const labeled = (id: string, updatedAt: string, labels: string[]) => ({ ...gridRow(id, updatedAt), labels });
  client.setQueryData<TasksGrid>(TASKS_GRID_QUERY_KEY, { tasks: [labeled("a", "1", ["voice"])], total: 1, at: 10 });
  const shown = () => client.getQueryData<TasksGrid>(TASKS_GRID_QUERY_KEY)?.tasks.map((t) => [t.id, t.labels]);
  applyGridChanges(client, [{ ids: ["a", "new"], rows: [gridRow("a", "3"), gridRow("new", "2")], at: 20 }]);
  assert.deepEqual(shown(), [["a", ["voice"]], ["new", []]]);
  applyGridChanges(client, [{ ids: ["a"], rows: [labeled("a", "4", [])], at: 30 }]);
  assert.deepEqual(shown(), [["a", []], ["new", []]], "an empty list still clears them");
  applyGridChanges(client, [{ ids: ["a"], rows: [gridRow("a", "5")], at: 50 }]);
  assert.deepEqual(reconcileGrid(client, { tasks: [labeled("a", "4", ["late"])], total: 1, at: 40 }).tasks[0].labels, ["late"], "a slower full read brings its own");
});

test("a streamed row doesn't pass the whole list off as freshly read", () => {
  const client = new QueryClient();
  client.setQueryData<TasksGrid>(TASKS_GRID_QUERY_KEY, { tasks: [gridRow("a", "1")], total: 1, at: 10 }, { updatedAt: 1000 });
  const state = () => client.getQueryState(TASKS_GRID_QUERY_KEY);
  applyGridChanges(client, [{ ids: ["a"], rows: [gridRow("a", "2", "edited")], at: 20 }]);
  assert.equal(state()?.dataUpdatedAt, 1000);
  assert.equal(state()?.isInvalidated, false);
  void client.invalidateQueries({ queryKey: TASKS_GRID_QUERY_KEY });
  applyGridChanges(client, [{ ids: ["a"], rows: [gridRow("a", "3", "again")], at: 30 }]);
  assert.deepEqual(titles(client.getQueryData<TasksGrid>(TASKS_GRID_QUERY_KEY)), ["again"]);
  assert.equal(state()?.isInvalidated, true, "the reload it was due still happens");
});

test("TASK-3987: a late event or a slow full read never brings back an older row", () => {
  const client = new QueryClient();
  client.setQueryData<TasksGrid>(TASKS_GRID_QUERY_KEY, { tasks: [gridRow("a", "1", "loaded")], total: 1, at: 100 });
  const shown = () => titles(client.getQueryData<TasksGrid>(TASKS_GRID_QUERY_KEY));
  applyGridChanges(client, [{ ids: ["a"], rows: [gridRow("a", "0", "before the load")], at: 50 }]);
  assert.deepEqual(shown(), ["loaded"]);
  applyGridChanges(client, [{ ids: ["a"], rows: [gridRow("a", "3", "newest")], at: 300 }]);
  applyGridChanges(client, [{ ids: ["a"], rows: [gridRow("a", "2", "late")], at: 200 }]);
  assert.deepEqual(shown(), ["newest"]);
  // A reload the server read at 250 lands after the event stamped 300; one read at 400 has everything.
  assert.deepEqual(titles(reconcileGrid(client, { tasks: [gridRow("a", "2", "reload")], total: 1, at: 250 })), ["newest"]);
  assert.deepEqual(titles(reconcileGrid(client, { tasks: [gridRow("a", "3", "full")], total: 1, at: 400 })), ["full"]);
});

test("an open card's reviews, commits and conversations refresh with their own task", () => {
  const client = new QueryClient();
  client.setQueryData(["task", "TASK-7"], { id: "cuid-1", shortId: "TASK-7" });
  client.setQueryData(["task", "cuid-2"], { id: "cuid-2", shortId: "TASK-8" });
  const mine = [["task-reviews", "cuid-1"], ["task-commits", "TASK-7"], ["task-commits", "cuid-1"],
    ["task-commits-foreign", "TASK-7", ["abc"]], ["task-conversation-context", "TASK-7", "u1"], ["task-commits", "TASK-9"]]; // TASK-9: not known to be another task
  const others = [["task-reviews", "cuid-2"], ["task-commits", "TASK-8"], ["task-review-availability"],
    ["task-conversation-context", "TASK-8", "u1"], ["task-conversation-context", "TASK-9", "u1"]];
  for (const key of [...mine, ...others]) client.setQueryData(key, {});
  invalidateTaskQueries(client, new Set(["cuid-1"]));
  for (const key of mine) assert.equal(client.getQueryState(key)?.isInvalidated, true, JSON.stringify(key));
  for (const key of others) assert.equal(client.getQueryState(key)?.isInvalidated, false, JSON.stringify(key));
  client.clear();
});
