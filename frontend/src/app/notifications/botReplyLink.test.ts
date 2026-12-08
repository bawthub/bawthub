import assert from "node:assert/strict";
import { test } from "node:test";
import { botReplyLink } from "./botReplyLink";

test("a bot reply opens its chat at the reply message", () => {
  assert.equal(botReplyLink("dash", { messageId: "m 1" }), "/chat/dash?message=m%201");
});

test("an entry without a message id falls back to the chat", () => {
  assert.equal(botReplyLink("dash", {}), "/chat/dash");
  assert.equal(botReplyLink("dash", null), "/chat/dash");
});
