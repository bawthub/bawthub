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

test("a running tool wins over the phase and carries its description", () => {
  const activity = { ...idle, calls: [call("Bash", { description: "Find the prompt template", command: "rg x" })] };
  assert.deepEqual(status(activity, phase("waiting_model")), { label: "Running Bash: Find the prompt template", tone: "busy" });
  const bare = { ...idle, calls: [call("mcp__bawthub__tasks_board", { q: "x" })] };
  assert.equal(status(bare, null).label, "Running tasks board");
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
