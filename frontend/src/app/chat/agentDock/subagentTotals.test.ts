import assert from "node:assert/strict";
import test from "node:test";
import { deriveDockState } from "./useAgentDock";
import type { SubagentInfo, ToolActivityCall } from "../activity/agentActivity";

const call = (id: string): ToolActivityCall => ({
  key: id, toolUseId: id, name: "Agent", turnId: "turn", messageId: "message",
  createdAt: "2026-09-27T12:00:00Z", index: 0, iteration: 0,
  arguments: {}, result: null, status: "pending",
});
const sub = (taskId: string, cumulative_tokens?: number): SubagentInfo => ({
  taskId, description: "Agent", status: "running", updatedAt: 1,
  usage: { total_tokens: 225, cumulative_tokens, tool_uses: 98 },
});
const batch = () => "message";

test("dock sums separate parents, not sibling workflow snapshots", () => {
  const dock = deriveDockState({ message: [call("a"), call("b")] }, {
    a: [sub("1", 1000), sub("2", 1200)], b: [sub("3", 300)],
  }, batch);
  assert.equal(dock.totalTokens, 1500);
  assert.equal(dock.entries[0].tokens, 1200);
});

test("unknown parent makes the total a labelled lower bound, never a silent zero", () => {
  const dock = deriveDockState({ message: [call("a"), call("b")] }, {
    a: [sub("1", 1000)], b: [sub("2")],
  }, batch);
  assert.equal(dock.totalTokens, 1000);
  assert.equal(dock.totalTokensPartial, true);
  assert.equal(dock.entries[1].tokens, null);
  const none = deriveDockState({ message: [call("b")] }, { b: [sub("2")] }, batch);
  assert.equal(none.totalTokens, null);
  assert.equal(none.totalTokensPartial, false);
});

test("screenshot regression: 36 tools with placeholder zero usage never displays zero consumed", () => {
  const dock = deriveDockState({ message: [call("a")] }, {
    a: [{ ...sub("1", 0), usage: { cumulative_tokens: 0, total_tokens: 9, tool_uses: 36 } }],
  }, batch);
  assert.equal(dock.activeCount, 1);
  assert.equal(dock.totalTools, 36);
  assert.equal(dock.totalTokens, null);
  assert.equal(dock.entries[0].tokens, null);
});

test("rekeyed duplicate parent cards are counted only once", () => {
  const dock = deriveDockState({ message: [call("a")], duplicate: [call("a")] }, {
    a: [sub("1", 1000)],
  }, batch);
  assert.equal(dock.entries.length, 1);
  assert.equal(dock.totalTokens, 1000);
  assert.equal(dock.totalTools, 98);
});

// TASK-2169: the user saw "1 agent running" while a Workflow ran ~6 workers.
const worker = (taskId: string, status: SubagentInfo["status"], tool_uses?: number,
  cumulative_tokens?: number, cumulative_partial?: boolean): SubagentInfo => ({
  taskId, description: `Worker ${taskId}`, status, updatedAt: 1,
  usage: { tool_uses, cumulative_tokens, cumulative_partial },
});

test("six simultaneous Workflow workers count as six agents, tools sum per task, usage once", () => {
  const workers = ["1", "2", "3", "4", "5", "6"].map((id) => worker(id, "running", 10, 5000));
  const dock = deriveDockState({ message: [{ ...call("wf"), name: "Workflow" }] }, { wf: workers }, batch);
  assert.equal(dock.entries.length, 1);
  assert.equal(dock.activeCount, 6);
  assert.equal(dock.activeRuns, 1);
  assert.equal(dock.totalTools, 60);
  assert.equal(dock.totalTokens, 5000);
  assert.deepEqual(dock.entries[0].workers.map((w) => [w.title, w.status, w.tools]),
    workers.map((w) => [w.description, "running", 10]));
});

test("mixed terminal and active workers across nested runs", () => {
  const dock = deriveDockState({ message: [{ ...call("wf"), name: "Workflow" }, call("solo")] }, {
    wf: [worker("1", "completed", 4, 900), worker("2", "failed", 2, 900), worker("3", "running", 1, 900)],
    solo: [worker("4", "running", 3, 100, true)],
  }, batch);
  assert.equal(dock.activeCount, 2);
  assert.equal(dock.totalTools, 10);
  assert.equal(dock.totalTokens, 1000);
  assert.equal(dock.totalTokensPartial, true);
  assert.equal(dock.entries[1].tokensPartial, true);
});

test("unattributed child tools stay at run level and are not replicated per worker", () => {
  const children = [1, 2, 3, 4, 5].map((i) => ({ ...call(`c${i}`), name: "Read", parentToolUseId: "wf" }));
  const dock = deriveDockState({ message: [{ ...call("wf"), name: "Workflow" }, ...children] }, {
    wf: [worker("1", "running"), worker("2", "running")],
  }, batch);
  assert.equal(dock.entries[0].toolCount, 5);
  assert.deepEqual(dock.entries[0].workers.map((w) => w.tools), [null, null]);
});

test("pending spawn before any task id still counts as one running agent", () => {
  const dock = deriveDockState({ message: [call("a")] }, {}, batch);
  assert.equal(dock.activeCount, 1);
  assert.equal(dock.activeRuns, 1);
  assert.equal(dock.totalTokens, null);
});

test("interrupted run shows its stale workers as interrupted, not running", () => {
  const dock = deriveDockState({ message: [{ ...call("wf"), name: "Workflow", status: "interrupted" }] }, {
    wf: [worker("1", "running"), worker("2", "completed")],
  }, batch);
  assert.equal(dock.activeCount, 0);
  assert.deepEqual(dock.entries[0].workers.map((w) => w.status), ["interrupted", "completed"]);
});

test("mixed batch: interrupted run's rows are interrupted while the active run keeps counting", () => {
  const dock = deriveDockState({ message: [
    { ...call("old"), name: "Workflow", status: "interrupted" },
    { ...call("live"), name: "Workflow" },
  ] }, {
    old: [worker("1", "running"), worker("2", "running")],
    live: [worker("3", "running"), worker("4", "completed")],
  }, batch);
  assert.equal(dock.activeCount, 1);
  assert.equal(dock.activeRuns, 1);
  assert.deepEqual(dock.entries.map((e) => e.workers.map((w) => w.status)),
    [["interrupted", "interrupted"], ["running", "completed"]]);
});
