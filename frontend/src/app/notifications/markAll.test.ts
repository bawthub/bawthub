import assert from "node:assert/strict";
import { test } from "node:test";
import { markAllDisabled } from "./markAll";

// TASK-1593: "Mark all" also clears the bot rail's unread dots, so it stays
// enabled when those dots are the only unread thing.

const idle = { healthAlertCount: 0, unreadCount: 0, isLoading: false, botRailUnread: false };

test("disabled when nothing is unread", () => {
  assert.equal(markAllDisabled(idle), true);
});

test("enabled when only bot rail dots are unread", () => {
  assert.equal(markAllDisabled({ ...idle, botRailUnread: true }), false);
});

test("enabled for bot rail dots even while the feed is loading", () => {
  assert.equal(markAllDisabled({ ...idle, botRailUnread: true, isLoading: true }), false);
});

test("health alerts and unread notifications keep their existing rules", () => {
  assert.equal(markAllDisabled({ ...idle, healthAlertCount: 1 }), false);
  assert.equal(markAllDisabled({ ...idle, unreadCount: 2 }), false);
  assert.equal(markAllDisabled({ ...idle, unreadCount: 2, isLoading: true }), true);
});
