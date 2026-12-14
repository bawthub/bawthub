import { test } from "node:test";
import assert from "node:assert/strict";
import { useChatStore } from "@/app/chat/useChatStore";
import {
  overlayTurnRows, resetTimelineTurnFeedForTests, startTimelineTurnFeed, takeMissingTurnBots, timelineTurnFeedRows,
} from "./timelineTurnFeed";

const complete = (botId: string, turnId: string, turnLog: Record<string, unknown> | null, userId = "u") =>
  useChatStore.getState().recordTurnCompletion({ turnId, botId, userId, status: "completed", turnLog, ts: 1 });

test("a streamed row survives a stale snapshot and an unmounted page", () => {
  resetTimelineTurnFeedForTests();
  useChatStore.setState({ turnCompletions: {} });
  startTimelineTurnFeed(12);
  // No component is listening (page unmounted or snapshot in flight).
  complete("a", "t2", { id: "t2", created_at: "2026-01-01T00:00:02Z", status: "ok" });
  const staleSnapshot = [{ _botId: "a", id: "t1", created_at: "2026-01-01T00:00:01Z" }];
  const shown = overlayTurnRows(staleSnapshot, timelineTurnFeedRows("u"), 12);
  assert.equal(timelineTurnFeedRows("someone-else").length, 0);
  assert.deepEqual(shown.map((r) => r.id), ["t2", "t1"]);
});

test("a completion without a row only flags its bot for a later re-read", () => {
  resetTimelineTurnFeedForTests();
  useChatStore.setState({ turnCompletions: {} });
  startTimelineTurnFeed(12);
  complete("b", "t9", null);
  assert.deepEqual(takeMissingTurnBots(), ["b"]);
  assert.deepEqual(takeMissingTurnBots(), []);
  assert.equal(timelineTurnFeedRows("u").length, 0);
});

test("a resync while the page is closed flags a re-read on the next open", () => {
  const win = new EventTarget();
  (globalThis as { window?: unknown }).window ??= win;
  resetTimelineTurnFeedForTests();
  startTimelineTurnFeed(12);
  (globalThis as unknown as { window: EventTarget }).window.dispatchEvent(new CustomEvent("app:resync", { detail: { reason: "wake" } }));
  assert.deepEqual(takeMissingTurnBots(), ["*"]);
});

test("one user's completions never evict another user's rows", () => {
  resetTimelineTurnFeedForTests();
  useChatStore.setState({ turnCompletions: {} });
  startTimelineTurnFeed(2);
  complete("a", "alice-1", { id: "alice-1", created_at: "2026-01-01T00:00:01Z" }, "alice");
  for (let i = 0; i < 3; i++) complete("a", `bob-${i}`, { id: `bob-${i}`, created_at: `2026-01-01T00:00:1${i}Z` }, "bob");
  assert.deepEqual(timelineTurnFeedRows("alice").map((r) => r.id), ["alice-1"]);
  assert.equal(timelineTurnFeedRows("bob").length, 2);
});
