import assert from "node:assert/strict";
import { test } from "node:test";
import { migrateTimelineDefault } from "./useChatUiStore";
import { DEFAULT_TIMELINE_RANGE } from "./timeline/timelineRange";

test("legacy choices survive migration, including explicit 30d; new bots still default to exactly7d", () => {
  const state = { byBot: {
    snark: { draft: "keep draft", timelineRange: { kind: "recent", days: 30 } },
    caid: { timelineRange: { kind: "custom", from: "2026-09-01", to: "2026-09-30" } },
    al: { timelineRange: { kind: "all" } },
  } };
  const migrated = migrateTimelineDefault(state) as typeof state;
  assert.deepEqual(migrated.byBot.snark.timelineRange, state.byBot.snark.timelineRange);
  assert.deepEqual(DEFAULT_TIMELINE_RANGE, { kind: "recent", days: 7 });
  assert.equal(migrated.byBot.snark.draft, "keep draft");
  assert.deepEqual(migrated.byBot.caid.timelineRange, state.byBot.caid.timelineRange);
  assert.deepEqual(migrated.byBot.al.timelineRange, state.byBot.al.timelineRange);
});
