import assert from "node:assert/strict";
import test from "node:test";
import { completionRows } from "./completionRows";
import { knownRowHeight, rememberRowHeight, rowHeightKeys } from "./knownRowHeights";
import type { ToolActivityCall } from "../activity/agentActivity";
import type { Message } from "../messageTypes";

test("a height is known only for the bot, width and row it was measured at", () => {
  rememberRowHeight("alpha", 700, "message:a:0", 120);
  assert.equal(knownRowHeight("alpha", 700, "message:a:0"), 120);
  assert.equal(knownRowHeight("alpha", 390, "message:a:0"), undefined);
  assert.equal(knownRowHeight("beta", 700, "message:a:0"), undefined);
});

test("a reply that changed is not given the height it had before", () => {
  const ask: Message = { id: "ask", role: "user", content: "Hello" };
  const reply = (content: string): Message => ({ id: "reply", role: "assistant", content, replyToMessageId: "ask" });
  const keys = (messages: Message[], tail = -1, activity: Record<string, ToolActivityCall[]> = {}) =>
    rowHeightKeys(completionRows(messages, tail), messages, activity);
  const live = keys([ask], 0);
  const half = keys([ask, reply("Half")]);
  const whole = keys([ask, reply("Half, then the rest")]);
  const tools = keys([ask, reply("Half")], -1, { ask: [{} as ToolActivityCall] });
  assert.equal(new Set([live, half, whole, tools].map((k) => k[1])).size, 4);
  assert.equal(new Set([live, half, whole, tools].map((k) => k[0])).size, 1);
  assert.deepEqual(keys([ask, reply("Half")]), half);
});

test("a hidden pane's zero size is never remembered", () => {
  rememberRowHeight("alpha", 0, "message:b:0", 50);
  rememberRowHeight("alpha", 700, "message:b:0", 0);
  assert.equal(knownRowHeight("alpha", 0, "message:b:0"), undefined);
  assert.equal(knownRowHeight("alpha", 700, "message:b:0"), undefined);
});

test("the oldest heights go first once the limit is reached", () => {
  rememberRowHeight("cap", 700, "first", 10);
  for (let i = 0; i < 4000; i++) rememberRowHeight("cap", 700, `row-${i}`, 10);
  assert.equal(knownRowHeight("cap", 700, "first"), undefined);
  assert.equal(knownRowHeight("cap", 700, "row-3999"), 10);
});
