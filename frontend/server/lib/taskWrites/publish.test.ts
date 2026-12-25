// Unit tests for the shared event sender (TASK-1396, TASK-1402): task_changed
// and project_changed go through one POST path with the same cap, timeout and
// never-reject contract; only the route and body differ.
//   node --experimental-test-module-mocks --import tsx --test server/lib/taskWrites/publish.test.ts

import assert from "node:assert/strict";
import test, { before, beforeEach, afterEach, mock } from "node:test";

const calls: Array<{ url: string; body: unknown; signal: unknown }> = [];
let fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
const realFetch = globalThis.fetch;
const realWarn = console.warn;
const warnings: string[] = [];

let publish: typeof import("./publish");

before(async () => {
  mock.module("../llmUrl", { namedExports: { resolveLlmUrl: async () => "http://llm.test//" } });
  publish = await import("./publish");
});

beforeEach(() => {
  calls.length = 0;
  warnings.length = 0;
  fetchImpl = async () => new Response(null, { status: 202 });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), signal: init.signal });
    return fetchImpl(url, init);
  }) as typeof fetch;
  console.warn = (...args: unknown[]) => { warnings.push(String(args[0])); };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

const ids = (n: number) => new Set(Array.from({ length: n }, (_, i) => `id${i}`));

test("each event posts to its own route with its own id field", async () => {
  await publish.publishTaskChanged(new Set(["t1", "t2"]));
  await publish.publishProjectChanged(new Set(["p1"]));
  assert.deepEqual(calls.map(({ url, body }) => ({ url, body })), [
    { url: "http://llm.test/v1/events/task-changed", body: { _type: "task_changed", task_ids: ["t1", "t2"] } },
    { url: "http://llm.test/v1/events/project-changed", body: { _type: "project_changed", project_ids: ["p1"] } },
  ]);
  assert.ok(calls.every((c) => c.signal instanceof AbortSignal), "every post has a timeout");
});

test("an empty set posts nothing; more than the cap posts null (refresh everything)", async () => {
  await publish.publishProjectChanged(new Set());
  await publish.publishTaskChanged(new Set());
  assert.equal(calls.length, 0);
  assert.deepEqual(publish.projectChangedBody(ids(publish.TASK_CHANGED_MAX_IDS))?.project_ids?.length, publish.TASK_CHANGED_MAX_IDS);
  assert.deepEqual(publish.projectChangedBody(ids(publish.TASK_CHANGED_MAX_IDS + 1)), { _type: "project_changed", project_ids: null });
  assert.deepEqual(publish.taskChangedBody(ids(publish.TASK_CHANGED_MAX_IDS + 1)), { _type: "task_changed", task_ids: null });
});

test("auth settings changes contain no metadata or credentials and use the existing relay", async () => {
  await publish.publishAuthSettingsChanged();
  assert.deepEqual(calls.map(({ url, body }) => ({ url, body })), [
    { url: "http://llm.test/v1/events/auth-settings-changed", body: { _type: "auth_settings_changed" } },
  ]);
  fetchImpl = async () => new Response(null, { status: 503 });
  await publish.publishAuthSettingsChanged();
  assert.deepEqual(warnings, ["[task-events] auth_settings_changed publish returned 503; dropped"]);
});

test("a failing or erroring endpoint is logged and dropped, never thrown", async () => {
  fetchImpl = async () => new Response(null, { status: 503 });
  await publish.publishProjectChanged(new Set(["p1"]));
  fetchImpl = async () => { throw new Error("connection refused"); };
  await publish.publishProjectChanged(new Set(["p1"]));
  await publish.publishTaskChanged(new Set(["t1"]));
  assert.deepEqual(warnings, [
    "[task-events] project_changed publish returned 503; dropped",
    "[task-events] project_changed publish failed; dropped",
    "[task-events] task_changed publish failed; dropped",
  ]);
});

test("task_changed carries the stamped BLOCKED total and rows only when known (TASK-3180, TASK-3987)", () => {
  assert.deepEqual(publish.taskChangedBody(new Set(["t1"]), { count: 3, at: 1000.5, rows: null }),
    { _type: "task_changed", task_ids: ["t1"], blocked_count: 3, blocked_count_at: 1000.5 });
  assert.deepEqual(publish.taskChangedBody(new Set(["t1"]), { count: 0, at: 1, rows: [] }),
    { _type: "task_changed", task_ids: ["t1"], blocked_count: 0, blocked_count_at: 1, rows: [] });
  assert.deepEqual(publish.taskChangedBody(new Set(["t1"]), null), { _type: "task_changed", task_ids: ["t1"] });
});
