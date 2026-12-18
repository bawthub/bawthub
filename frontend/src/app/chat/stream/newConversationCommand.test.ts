import assert from "node:assert/strict";
import test from "node:test";

import {
  isBareNewConversationCommand,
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

test("a /new with only a history size is bare; anything else after it is a message", () => {
  assert.equal(isBareNewConversationCommand("/new"), true);
  assert.equal(isBareNewConversationCommand(" /new 1h "), true);
  assert.equal(isBareNewConversationCommand("/new 90m"), true);
  assert.equal(isBareNewConversationCommand("/new 30K"), true);
  assert.equal(isBareNewConversationCommand("/new 1h keep going"), false);
  assert.equal(isBareNewConversationCommand("/new hello"), false);
  assert.equal(isBareNewConversationCommand("/new 7d"), true);
  assert.equal(isBareNewConversationCommand("/new 2W"), true);
  assert.equal(isBareNewConversationCommand("/new 0d"), false);
  assert.equal(isBareNewConversationCommand("/new 7d continue"), false);
  assert.equal(isBareNewConversationCommand("/newer"), false);
});

test("/new bypasses an explicitly selected thread", () => {
  assert.equal(resolveSessionIdForSend("/new", SESSION_ID), null);
  assert.equal(resolveSessionIdForSend("/new hello", SESSION_ID), null);
  assert.equal(resolveSessionIdForSend("ordinary message", SESSION_ID), SESSION_ID);
});
