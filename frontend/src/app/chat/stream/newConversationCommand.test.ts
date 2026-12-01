import assert from "node:assert/strict";
import test from "node:test";

import {
  isNewConversationCommand,
  resolveSessionIdForSend,
} from "./newConversationCommand";

const SESSION_ID = "d184849a-2785-49e4-93d9-65771fc8b4dd";

test("recognizes bare and message-bearing /new commands", () => {
  assert.equal(isNewConversationCommand("/new"), true);
  assert.equal(isNewConversationCommand("   /new"), true);
  assert.equal(isNewConversationCommand("/new hello"), true);
  assert.equal(isNewConversationCommand("/new\nhello"), true);
});

test("does not treat command prefixes as /new", () => {
  assert.equal(isNewConversationCommand("/newsletter"), false);
  assert.equal(isNewConversationCommand("hello /new"), false);
  assert.equal(isNewConversationCommand("/newer"), false);
});

test("/new bypasses an explicitly selected thread", () => {
  assert.equal(resolveSessionIdForSend("/new", SESSION_ID), null);
  assert.equal(resolveSessionIdForSend("/new hello", SESSION_ID), null);
  assert.equal(resolveSessionIdForSend("ordinary message", SESSION_ID), SESSION_ID);
});
