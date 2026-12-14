import assert from "node:assert/strict";
import test from "node:test";
import { rowFitsEvent } from "./notificationEventRows";
import type { NotificationItem } from "./notificationEvents";

const row: NotificationItem = {
  id: "cmxm5uiym00sx0mny6v6f4cn7", botId: "bot-a", turnId: "turn-1", title: "vex replied", body: null,
  severity: "INFO", kind: "bot_reply", createdAt: "2026-12-13T18:00:00.000Z", readAt: null, metadata: null,
};

test("codex r1 blocker 5: rows longer than llm-bawt's event caps go out as a reload, not a rejected event", () => {
  assert.equal(rowFitsEvent(row), true);
  assert.equal(rowFitsEvent({ ...row, title: "x".repeat(2000) }), true);
  assert.equal(rowFitsEvent({ ...row, title: "x".repeat(2001) }), false);
  assert.equal(rowFitsEvent({ ...row, body: "x".repeat(20001) }), false);
  assert.equal(rowFitsEvent({ ...row, turnId: "t".repeat(513) }), false);
});
