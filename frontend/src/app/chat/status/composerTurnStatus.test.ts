import assert from "node:assert/strict";
import test from "node:test";
import type { ToolActivityCall } from "../activity/agentActivity";
import type { TurnActivity } from "../reasoning/turnActivity";
import type { LiveUpstreamStatus } from "./liveUpstreamStatus";
import { composerTurnStatus } from "./composerTurnStatus";

const NOW = 1_000_000_000;
const idle: TurnActivity = { parts: [], calls: [], ordered: false };
const phase = (kind: LiveUpstreamStatus["phase"], secondsAgo = 0): LiveUpstreamStatus => ({
  botId: "fixture", turnId: "t1", userMessageId: "u1", text: "", state: kind, phase: kind,
  since: NOW / 1000 - secondsAgo, updatedAt: NOW,
});
const call = (name: string, args: unknown): ToolActivityCall => ({
  key: "k", turnId: "t1", messageId: "u1", createdAt: "", index: 0, iteration: 1,
  name, arguments: args, result: null, status: "pending",
});
const status = (activity: TurnActivity, p: LiveUpstreamStatus | null, writing = false, now = NOW) => {
  const { label, tone } = composerTurnStatus({ activity, phase: p, writing, now });
  return { label, tone };
};
const keyOf = (activity: TurnActivity, p: LiveUpstreamStatus | null, now = NOW) =>
  composerTurnStatus({ activity, phase: p, writing: false, now }).key;

test("TASK-3227: the status key changes with each new tool call, not with ticking words", () => {
  const first = { ...idle, calls: [call("Bash", {})] };
  const second = { ...idle, calls: [{ ...call("Bash", {}), status: "completed" as const }, { ...call("Bash", {}), key: "k2", index: 1 }] };
  assert.notEqual(keyOf(first, null), keyOf(second, null));
  assert.equal(keyOf(idle, phase("stalled", 30)), keyOf(idle, phase("stalled", 30), NOW + 5_000));
  assert.notEqual(keyOf(idle, phase("reasoning")), keyOf(idle, phase("waiting_model")));
});

test("server phases name what the model is doing", () => {
  assert.deepEqual(status(idle, phase("waiting_model")), { label: "Waiting for the model", tone: "busy" });
  assert.deepEqual(status(idle, phase("reasoning")), { label: "Thinking", tone: "busy" });
  assert.deepEqual(status(idle, phase("compacting")), { label: "Compacting", tone: "busy" });
});

test("a silent model is amber and says for how long", () => {
  assert.deepEqual(status(idle, phase("stalled", 90)), { label: "No reply from the model for 1:30", tone: "attention" });
  assert.deepEqual(status(idle, phase("retrying")), { label: "No reply from the model · retrying", tone: "attention" });
  assert.equal(status(idle, phase("reconnecting")).tone, "attention");
});

test("TASK-3843: a silent model on the user's own server reads as slow, not stuck", () => {
  const slow = composerTurnStatus({ activity: idle, phase: { ...phase("stalled", 90), selfHosted: true }, writing: false, now: NOW });
  assert.deepEqual(slow, {
    key: "stalled",
    label: "No reply after 1:30. This model may be too slow for its computer",
    shortLabel: "Model may be too slow",
    tone: "attention",
  });
});

test("TASK-3781: a compaction wins over an open tool, but not over a wait on the user", () => {
  const running = { ...idle, calls: [call("Bash", { description: "Run the tests" })] };
  assert.deepEqual(status(running, phase("compacting")), { label: "Compacting", tone: "busy" });
  assert.equal(keyOf(running, phase("compacting")), "Compacting");
});

test("a running tool wins over other phases and carries its description", () => {
  const activity = { ...idle, calls: [call("Bash", { description: "Find the prompt template", command: "rg x" })] };
  assert.deepEqual(status(activity, phase("waiting_model")), { label: "Running Bash: Find the prompt template", tone: "busy" });
  const bare = { ...idle, calls: [call("mcp__bawthub__tasks_board", { q: "x" })] };
  assert.equal(status(bare, null).label, "Running tasks board");
});

test("TASK-3778: a tool status offers shorter words beside the full label", () => {
  const shown = (name: string, args: unknown = {}) => {
    const { label, shortLabel } = composerTurnStatus({ activity: { ...idle, calls: [call(name, args)] }, phase: null, writing: false, now: NOW });
    return [label, shortLabel];
  };
  assert.deepEqual(shown("Bash", { description: "Find the prompt template" }), ["Running Bash: Find the prompt template", "Find the prompt template"]);
  assert.deepEqual(shown("mcp__playwright__browser_run_code_unsafe"), ["Running browser run code unsafe", "Using the browser"]);
  assert.deepEqual(shown("mcp__example__reticulate_splines"), ["Running reticulate splines", undefined]);
  assert.equal(composerTurnStatus({ activity: idle, phase: phase("reasoning"), writing: false, now: NOW }).shortLabel, undefined);
});

test("TASK-3764: a description still being written is not shown until it is whole", () => {
  const label = (args: unknown) => status({ ...idle, calls: [{ ...call("Bash", args), argsSeq: 1 }] }, null).label;
  assert.equal(label({ description: "Find the pro" }), "Running Bash");
  assert.equal(label({ description: "Find the prompt", command: "rg" }), "Running Bash: Find the prompt");
});

test("waiting on the user is amber and wins over everything", () => {
  const activity = { ...idle, waiting: "approval" as const, calls: [call("Bash", {})] };
  assert.deepEqual(status(activity, phase("stalled", 60)), { label: "Awaiting approval", tone: "attention" });
  assert.equal(status({ ...idle, waiting: "question" }, null).label, "Waiting for your answer");
});

test("with no phase: Writing, else Thinking after activity, else Waiting for the model", () => {
  assert.equal(status(idle, null, true).label, "Writing");
  assert.equal(status(idle, null, false).label, "Waiting for the model");
  const done = { ...idle, calls: [{ ...call("Bash", {}), status: "completed" as const }] };
  assert.equal(status(done, null).label, "Thinking");
  const thought = { ...idle, parts: [{ kind: "reasoning" as const, key: "r", text: "hmm", offset: null }] };
  assert.equal(status(thought, null).label, "Thinking");
});

test("TASK-3760: finished text waiting on a background command is not Writing", () => {
  const wait = { ...phase("waiting_background", 45), text: "Waiting on a background command: Run the benchmark" };
  const shown = composerTurnStatus({ activity: idle, phase: wait, writing: true, now: NOW });
  assert.equal(shown.label, "Waiting on: Run the benchmark");
  assert.equal(shown.tone, "busy");
  assert.equal(shown.since, NOW - 45_000);
  assert.equal(status(idle, phase("waiting_background"), true).label, "Waiting on a background command");
  assert.equal(status(idle, null, true).label, "Writing");
});
