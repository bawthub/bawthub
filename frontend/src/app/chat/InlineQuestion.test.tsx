import assert from "node:assert/strict";
import test from "node:test";
import { questionForCall, questionStatusLabel } from "./questionResolution";
import type { ToolActivityCall } from "./activity/agentActivity";

const turnId = "turn-with-two-questions";
const call = (toolUseId?: string): ToolActivityCall => ({
  key: toolUseId ?? "legacy-call", toolUseId, turnId, messageId: "user-1",
  createdAt: new Date().toISOString(), index: 0, iteration: 0,
  name: "AskUserQuestion", arguments: {}, result: null, status: "pending",
});
const first = { toolUseId: "question-1", turnId, status: "answered" };
const second = { toolUseId: "question-2", turnId, status: "awaiting" };

test("a second awaiting question on the same turn cannot hide the first answer", () => {
  const resolved = { [first.toolUseId]: first };
  const pending = { [second.toolUseId]: second };
  assert.equal(questionForCall(call(first.toolUseId), resolved, false), first);
  assert.equal(questionForCall(call(first.toolUseId), pending, false), null);
  assert.equal(questionForCall(call(second.toolUseId), pending, false), second);
});

test("each question matches its own answer, never an earlier sibling's", () => {
  const resolved = { [first.toolUseId]: first, [second.toolUseId]: second };
  assert.equal(questionForCall(call(first.toolUseId), resolved, false), first);
  assert.equal(questionForCall(call(second.toolUseId), resolved, false), second);
});

test("a legacy call falls back by turn only when the turn has a single ask", () => {
  assert.equal(questionForCall(call(), { [first.toolUseId]: first }, true), first);
  assert.equal(questionForCall(call(), { [first.toolUseId]: first }, false), null);
});

test("a stopped or replaced question reads expired, not answered (TASK-3306)", () => {
  assert.equal(questionStatusLabel("answered"), "answered");
  assert.equal(questionStatusLabel("skipped"), "skipped");
  assert.equal(questionStatusLabel("abandoned"), "expired");
  assert.equal(questionStatusLabel("superseded"), "expired");
  assert.equal(questionStatusLabel("unanswered"), "not answered");
});
