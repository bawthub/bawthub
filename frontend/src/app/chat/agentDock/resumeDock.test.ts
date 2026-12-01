import assert from "node:assert/strict";
import test from "node:test";
import { deriveDockState } from "./useAgentDock";
import { mergeSubagent } from "../activity/subagentUsage";
import type { SubagentFailure, SubagentInfo, ToolActivityCall } from "../activity/agentActivity";

// TASK-1148: serial SendMessage resumes in the floating dock.

const call = (id: string, name: string, extra: Partial<ToolActivityCall> = {}): ToolActivityCall => ({
  key: id, toolUseId: id, name, turnId: "turn", messageId: "message",
  createdAt: "2026-10-21T12:00:00Z", index: 0, iteration: 0,
  arguments: name === "SendMessage" ? { to: "a1", message: "PING", summary: `ping ${id}` } : {},
  result: null, status: "pending", ...extra,
});
const failure: SubagentFailure = {
  status: "timed_out", stopped_by: "bridge_liveness",
  reason: "no sub-agent activity for 331s (liveness limit 300s); stopped by the bridge",
  tool_use_id: "sendA", task_id: "taskA", idle_seconds: 331, limit_seconds: 300,
};
const sub = (taskId: string, status: SubagentInfo["status"], extra: Partial<SubagentInfo> = {}): SubagentInfo => ({
  taskId, description: "", status, updatedAt: 1, ...extra,
});
const batch = () => "message";

test("timed-out resume fails its own entry and the queued sibling shows as queued", () => {
  const dock = deriveDockState({
    older: [call("spawnA1", "Agent", { status: "completed", messageId: "older" })],
    message: [
      call("sendA", "SendMessage", { status: "completed", error: true }),
      call("sendB", "SendMessage", { createdAt: "2026-10-21T12:00:01Z" }),
    ],
  }, { spawnA1: [sub("a1", "completed")], sendA: [sub("taskA", "timed_out", { failure })] }, batch);

  const [a, b] = dock.entries;
  assert.equal(a.id, "sendA");
  assert.equal(a.active, false);
  assert.equal(a.failed, true);
  assert.equal(a.failureReason, failure.reason);
  assert.equal(a.title, "ping sendA");
  assert.equal(b.id, "sendB");
  assert.equal(b.queued, true);
  assert.equal(b.failed, false);
  // TASK-2169: a queued resume is shown as queued, not as a running worker.
  assert.equal(dock.activeCount, 0);
  assert.equal(dock.activeRuns, 1);
  assert.equal(dock.queuedCount, 1);
});

test("a resume replaces its task's spawn entry instead of duplicating it", () => {
  const dock = deriveDockState({
    message: [
      call("spawnA", "Agent", { status: "completed" }),
      call("sendA", "SendMessage", { createdAt: "2026-10-21T12:00:05Z" }),
    ],
  }, {
    spawnA: [sub("taskA", "completed")],
    sendA: [sub("taskA", "running")],
  }, batch);
  assert.deepEqual(dock.entries.map((e) => e.id), ["sendA"]);
  assert.equal(dock.entries[0].active, true);
});

test("nested sends and plain finished messages stay out of the dock", () => {
  const dock = deriveDockState({
    message: [
      call("spawnA", "Agent"),
      call("nested", "SendMessage", { parentToolUseId: "spawnA" }),
      call("plain", "SendMessage", { status: "completed" }),
    ],
  }, { spawnA: [sub("taskA", "running")] }, batch);
  assert.deepEqual(dock.entries.map((e) => e.id), ["spawnA"]);
  assert.deepEqual(dock.entries[0].children.map((c) => c.toolUseId), ["nested"]);
});

test("timed_out is terminal and keeps its diagnostic through a later notification", () => {
  const timedOut = mergeSubagent(sub("taskA", "running"), sub("taskA", "timed_out", { failure, updatedAt: 2 }));
  const later = mergeSubagent(timedOut, sub("taskA", "running", { updatedAt: 3 }));
  assert.equal(later.status, "timed_out");
  assert.equal(later.failure?.reason, failure.reason);
});

test("a pending plain message to a running or unknown agent is not a queued worker", () => {
  const fyi = (id: string, to: string) =>
    call(id, "SendMessage", { arguments: { to, message: "FYI" } });
  const dock = deriveDockState({
    message: [call("spawnA", "Agent"), fyi("toRunning", "a1"), fyi("toUnknown", "nobody")],
  }, { spawnA: [sub("a1", "running")] }, batch);
  assert.deepEqual(dock.entries.map((e) => e.id), ["spawnA"]);
  assert.equal(dock.entries.some((e) => e.queued), false);
  assert.equal(dock.activeCount, 1);
});

test("a resume takes its task out of a multi-task Workflow entry, counted once", () => {
  const usage = (tokens: number) => ({ cumulative_tokens: tokens, tool_uses: 1 });
  const dock = deriveDockState({
    message: [
      call("wf", "Workflow", { status: "completed" }),
      call("sendA", "SendMessage", { createdAt: "2026-10-21T12:00:05Z" }),
    ],
  }, {
    wf: [sub("taskA", "completed", { usage: usage(100) }), sub("taskB", "completed", { usage: usage(50) })],
    sendA: [sub("taskA", "running", { usage: usage(7) })],
  }, batch);
  assert.deepEqual(dock.entries.map((e) => e.id), ["wf", "sendA"]);
  assert.deepEqual(dock.entries[0].subagents.map((s) => s.taskId), ["taskB"]);
  assert.deepEqual(dock.entries[1].subagents.map((s) => s.taskId), ["taskA"]);
  const taskIds = dock.entries.flatMap((e) => e.subagents.map((s) => s.taskId));
  assert.equal(new Set(taskIds).size, taskIds.length);
  assert.equal(dock.activeCount, 1);
  assert.equal(dock.totalTokens, 57); // taskB 50 + resumed taskA 7, not the stale spawn's 100
});

test("a pending message to a worker whose resume is running is not another queued worker", () => {
  const dock = deriveDockState({
    message: [
      call("spawnA", "Agent", { status: "completed" }),
      call("resumeA", "SendMessage", { createdAt: "2026-10-21T12:00:05Z", arguments: { to: "a1", message: "go" } }),
      call("fyi", "SendMessage", { createdAt: "2026-10-21T12:00:06Z", arguments: { to: "a1", message: "FYI" } }),
    ],
  }, { spawnA: [sub("a1", "completed")], resumeA: [sub("a1", "running")] }, batch);
  assert.deepEqual(dock.entries.map((e) => e.id), ["resumeA"]);
  assert.equal(dock.entries[0].queued, false);
  assert.equal(dock.activeCount, 1);
});
