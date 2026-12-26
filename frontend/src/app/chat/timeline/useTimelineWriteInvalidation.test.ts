import assert from "node:assert/strict";
import { test } from "node:test";
import type { TimelineIndex } from "@/lib/timelineTypes";
import { turnCompleteNeedsTimelineRefetch } from "./useTimelineWriteInvalidation";

const TS = Date.UTC(2026, 0, 15, 12) / 1000;

function index(date: string, sessionIds: string[]): TimelineIndex {
  return {
    bot_id: "sample-bot", session_id: null, tz: "UTC", version: "v1", sessions: [],
    days: [{
      date, first_message_id: "m1", first_ts: TS, last_ts: TS, message_count: 2, user_prompt_count: 1,
      session_ids: sessionIds,
      segments: sessionIds.map((session_id) => ({
        session_id, first_message_id: "m1", first_ts: TS, last_ts: TS, message_count: 2, user_prompt_count: 1,
      })),
    }],
  };
}

test("a turn in a thread already marked today loads nothing", () => {
  assert.equal(turnCompleteNeedsTimelineRefetch([index("2026-01-15", ["s1"])], { session_id: "s1", ts: TS }), false);
});

test("no cached index means nothing to refresh", () => {
  assert.equal(turnCompleteNeedsTimelineRefetch([], { session_id: "s1", ts: TS }), false);
  assert.equal(turnCompleteNeedsTimelineRefetch([undefined], { session_id: "s1", ts: TS }), false);
});

test("a new thread or a new day still refreshes the index", () => {
  assert.equal(turnCompleteNeedsTimelineRefetch([index("2026-01-15", ["s1"])], { session_id: "s2", ts: TS }), true);
  assert.equal(turnCompleteNeedsTimelineRefetch([index("2026-01-14", ["s1"])], { session_id: "s1", ts: TS }), true);
  assert.equal(turnCompleteNeedsTimelineRefetch([index("2026-01-15", ["s1"])], { ts: TS }), true);
});
