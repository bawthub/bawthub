import { test } from "node:test";
import assert from "node:assert/strict";
import { avatarChatSidePanes } from "./avatarPane";

test("avatar chat side fits panes in its share of the window (TASK-3654)", () => {
  assert.equal(avatarChatSidePanes(390, 55), 0); // phone: no side panes
  assert.equal(avatarChatSidePanes(1024, 55), 1); // 563px: one chat only
  assert.equal(avatarChatSidePanes(1440, 55), 2); // 792px: room for one more
  assert.equal(avatarChatSidePanes(3440, 70), 4); // capped
});
