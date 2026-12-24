import assert from "node:assert/strict";
import test from "node:test";

import type { Message } from "../messageTypes";
import { sortMessages } from "./messageMerge";

const row = (id: string, timestamp: number, extra: Partial<Message> = {}): Message =>
  ({ id, role: "user", content: id, timestamp, ...extra }) as Message;
const ids = (rows: Message[]) => sortMessages(rows).map((message) => message.id);

test("a reply never sorts above its own prompt when their clocks disagree", () => {
  assert.deepEqual(ids([
    row("u1", 100),
    row("a2", 101.9, { role: "assistant", replyToMessageId: "u2" }),
    row("u2", 102),
    row("u3", 103),
  ]), ["u1", "u2", "a2", "u3"]);
});

test("a later reply keeps its own time, and one without a loaded prompt is untouched", () => {
  assert.deepEqual(ids([
    row("a1", 105, { role: "assistant", replyToMessageId: "u1" }),
    row("u1", 100),
    row("u2", 102),
    row("a0", 90, { role: "assistant", replyToMessageId: "gone" }),
  ]), ["a0", "u1", "u2", "a1"]);
});
