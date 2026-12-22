import assert from "node:assert/strict";
import test from "node:test";
import type { ToolActivityCall } from "./activity/agentActivity";
import { dropToolDraft, refillToolDraft, shortArgsChanged, withToolDraft } from "./toolDrafts";

const call = (callId: string, argsSeq?: number) => ({
  callId, name: "Bash", arguments: { command: "start" }, status: "pending", argsSeq,
}) as ToolActivityCall;

test("a call shows its newest draft and ignores older ones", () => {
  refillToolDraft("a", 3, { command: "three" });
  refillToolDraft("a", 2, { command: "two" });
  assert.deepEqual(withToolDraft(call("a", 0)).arguments, { command: "three" });
  assert.deepEqual(withToolDraft(call("b", 0)).arguments, { command: "start" });
});

test("a call with its full arguments never shows a draft", () => {
  refillToolDraft("c", 9, { command: "partial" });
  const final = call("c");
  assert.equal(withToolDraft(final), final);
  dropToolDraft("c");
  assert.deepEqual(withToolDraft(call("c", 0)).arguments, { command: "start" });
});

test("a call stopped mid-draft keeps its newest text and order", () => {
  refillToolDraft("stopped", 8, { command: "eight" });
  for (let i = 0; i < 200; i++) refillToolDraft(`other-${i}`, 1, { command: "other" });
  refillToolDraft("stopped", 5, { command: "five" });
  assert.deepEqual(withToolDraft({ ...call("stopped", 0), status: "interrupted" }).arguments, { command: "eight" });
});

test("only a change to something other than a long text needs the row", () => {
  const long = "x".repeat(300);
  assert.equal(shortArgsChanged({ command: long }, { command: `${long}y` }), false);
  assert.equal(shortArgsChanged({ command: long }, { command: long, description: "List" }), true);
  assert.equal(shortArgsChanged({ description: "List" }, { description: "List files" }), true);
  assert.equal(shortArgsChanged({ edits: [1] }, { edits: [1, 2] }), true);
  assert.equal(shortArgsChanged({ edits: [long] }, { edits: [long, "y"] }), false);
  assert.equal(shortArgsChanged({ timeout: 5, command: long }, { timeout: 5, command: `${long}y` }), false);
});
