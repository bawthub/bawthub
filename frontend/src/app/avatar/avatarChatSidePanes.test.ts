import { test } from "node:test";
import assert from "node:assert/strict";
import { avatarChatSidePanes, studioFitsBeside } from "./avatarPane";

test("avatar chat side fits panes in its share of the window (TASK-3654)", () => {
  assert.equal(avatarChatSidePanes(390, 55), 0); // phone: no side panes
  assert.equal(avatarChatSidePanes(1024, 55), 1); // 563px: one chat only
  assert.equal(avatarChatSidePanes(1440, 55), 2); // 792px: room for one more
  assert.equal(avatarChatSidePanes(3440, 70), 4); // capped
});

test("Studio floats beside the model only when the avatar's own area has room (TASK-3932)", () => {
  assert.equal(studioFitsBeside(1440, 900), true); // no chat beside it
  assert.equal(studioFitsBeside(642, 900), false); // 1440 window, chat at 55%
  assert.equal(studioFitsBeside(1542, 1440), true); // 3440 window, chat at 55%
  assert.equal(studioFitsBeside(390, 844), false); // phone
});
