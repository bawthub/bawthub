import assert from "node:assert/strict";
import test from "node:test";
import type { SubagentInfo, ToolActivityCall } from "./agentActivity";
import { backgroundJobs } from "./backgroundJobs";
import { toolReaderKey } from "../toolIdentity";

const BOT = "jobs-fixture";
const call = (toolUseId: string, over: Partial<ToolActivityCall> = {}): ToolActivityCall => ({
  key: toolUseId, turnId: "t", messageId: "m", index: 1, iteration: 1, name: "Bash", toolUseId,
  createdAt: "2026-12-21T20:00:00Z", status: "completed", durationMs: 40,
  arguments: { command: "sleep 60", description: "Wait a minute", run_in_background: true }, result: "Running in background", ...over,
});
const agent = (toolUseId: string, over: Partial<ToolActivityCall> = {}) =>
  call(toolUseId, { name: "Agent", arguments: { description: "Check the phone layout" }, ...over });
const worker = (status: SubagentInfo["status"]): SubagentInfo[] => [{ taskId: "w", description: "", status, updatedAt: 1 }];
const running = worker("running");
const list = (calls: ToolActivityCall[], workers: Record<string, SubagentInfo[]>, completions = {}) =>
  backgroundJobs(calls, workers, BOT, completions);

test("a returned background launch is a job until its worker ends", () => {
  const command = call("a");
  assert.deepEqual(list([command], { a: running }).map(({ key, kind, name }) => ({ key, kind, name })),
    [{ key: toolReaderKey(command), kind: "Bash", name: "Wait a minute" }]);
  for (const status of ["completed", "failed", "stopped"] as const) assert.deepEqual(list([command], { a: worker(status) }), []);
});

test("commands and agents keep their launch order", () => {
  const jobs = list([agent("a"), call("b", { arguments: { command: "make all", run_in_background: true } }), call("c")],
    { a: running, b: running, c: running });
  assert.deepEqual(jobs.map((job) => [job.kind, job.name]), [["Agent", "Check the phone layout"], ["Bash", "make all"], ["Bash", "Wait a minute"]]);
});

test("a job whose end was never reported goes when its turn is over", () => {
  assert.deepEqual(list([call("a"), agent("b")], { a: running, b: running }, { [`${BOT}:t`]: {} }), []);
  assert.deepEqual(list([agent("a", { turnEndedAt: "2026-12-21T20:05:00Z" })], { a: running }), []);
});

test("ordinary commands, open calls and an agent's own work are not jobs", () => {
  assert.deepEqual(list([
    call("slow", { arguments: { command: "sleep 60" } }),
    agent("open", { status: "pending" }),
    call("inner", { parentToolUseId: "open" }),
    call("unknown"),
  ], { slow: running, open: running, inner: running }), []);
});

test("a launch without a description takes its running worker's", () => {
  const workers = { a: [{ ...running[0]!, description: "Build all release targets" }] };
  assert.deepEqual(list([call("a", { arguments: { command: "make all", run_in_background: true } })], workers).map((job) => job.name),
    ["Build all release targets"]);
});
