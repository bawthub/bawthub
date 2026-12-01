import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolActivityCall } from "../activity/agentActivity";
import { buildTurnActivity } from "./turnActivity";
import { thoughtSummaryLabel, turnActivityStatus } from "./turnActivityStatus";

const call = (status: ToolActivityCall["status"], extra: Partial<ToolActivityCall> = {}): ToolActivityCall => ({
  key: "tool-1", turnId: "turn-1", messageId: "prompt-1", createdAt: "2026-10-12T00:00:00Z",
  name: "browser_take_screenshot", index: 0, iteration: 0,
  arguments: {}, result: null, status, ...extra,
});
const activity = (calls: ToolActivityCall[] = []) =>
  buildTurnActivity({ userMessageId: "prompt-1", reasoning: "text", calls });

test("only observed pending tools get a running label", () => {
  assert.equal(turnActivityStatus(activity([call("pending")]), true).label, "Running browser take screenshot");
  assert.equal(turnActivityStatus(activity([call("completed")]), true).label, "Thinking…");
  assert.equal(turnActivityStatus(activity(), true).label, "Thinking…");
});

test("finished status counts top-level calls and handles failures and interruptions", () => {
  assert.equal(thoughtSummaryLabel(0), "Thought process");
  assert.equal(thoughtSummaryLabel(2), "Thought process · 2 tools");
  assert.equal(turnActivityStatus(activity([call("completed")]), false).label, "Thought process · 1 tool");
  assert.equal(turnActivityStatus(activity([call("completed", { error: true })]), false).label, "browser take screenshot failed");
  assert.equal(turnActivityStatus(activity([call("interrupted")]), false).label, "browser take screenshot interrupted");
  assert.equal(turnActivityStatus({ ...activity(), terminalError: true }, false).label, "Turn interrupted");
  assert.equal(turnActivityStatus(activity([call("completed"), call("completed", { key: "nested", parentToolUseId: "tool-1", callId: "call-2" })]), false).toolCount, 1);
});

test("approval and question holds outrank a pending call, with no fake running state", () => {
  assert.equal(turnActivityStatus({ ...activity([call("pending")]), waiting: "approval" }, true).label, "Awaiting approval");
  assert.equal(turnActivityStatus({ ...activity([call("pending")]), waiting: "question" }, true).label, "Waiting for your answer");
});
