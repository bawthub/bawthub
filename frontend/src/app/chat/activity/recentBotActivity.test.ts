import assert from "node:assert/strict";
import test from "node:test";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { useChatStore } from "../useChatStore";
import { mergeBotActivity, selectBotActivity, useRecentBotActivity } from "./recentBotActivity";
import { sortBotsByRecentActivity } from "../../(app)/(dashboard)/homeBotGroups";

const start = (bot_id: string, ts: number, user_id = "activity-test-user") => ({
  _type: "turn_start", turn_id: `${bot_id}-${ts}`, bot_id, user_id, ts,
});

function reset() {
  useRecentBotActivity.setState({ byUser: {} });
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
}

test("global streamed starts reorder Home even with no mounted chat or user-message payload", () => {
  reset();
  const bots = [{ slug: "activity-first" }, { slug: "activity-second" }];
  const snapshot = [{ bot_id: "activity-first", created_at: new Date(100_000).toISOString() }];
  dispatchUnifiedEvent(JSON.stringify(start("activity-second", 200)));
  const live = selectBotActivity(useRecentBotActivity.getState(), "activity-test-user");
  assert.equal(live["activity-second"], 200_000);
  assert.deepEqual(sortBotsByRecentActivity(bots, mergeBotActivity(snapshot, live)), [bots[1], bots[0]]);
});

test("replayed or out-of-order starts cannot roll back activity or notify again", () => {
  reset();
  const record = useRecentBotActivity.getState().recordStart;
  record(start("activity-first", 200));
  const before = useRecentBotActivity.getState();
  record(start("activity-first", 100));
  record(start("activity-first", 200));
  assert.equal(useRecentBotActivity.getState(), before);
});

test("user activity is isolated and survives reading another user's roster", () => {
  reset();
  const record = useRecentBotActivity.getState().recordStart;
  record(start("activity-first", 200));
  record(start("activity-second", 300, "other-user"));
  const state = useRecentBotActivity.getState();
  assert.deepEqual(selectBotActivity(state, "activity-test-user"), { "activity-first": 200_000 });
  assert.deepEqual(selectBotActivity(state, "other-user"), { "activity-second": 300_000 });
  assert.deepEqual(selectBotActivity(state, ""), {});
  assert.equal(selectBotActivity(state, ""), selectBotActivity(state, "missing"));
});

test("late bootstrap and reconnect snapshots merge monotonically with live starts", () => {
  const snapshot = [
    { bot_id: "first", created_at: new Date(100_000).toISOString() },
    { bot_id: "second", created_at: new Date(400_000).toISOString() },
    { bot_id: "second", created_at: new Date(50_000).toISOString() },
    { bot_id: "invalid", created_at: "bad-date" },
  ];
  const live = { first: 200_000, second: 300_000, third: 500_000 };
  const result = mergeBotActivity(snapshot, live);
  assert.equal(Date.parse(result.get("first")!), 200_000);
  assert.equal(Date.parse(result.get("second")!), 400_000);
  assert.equal(Date.parse(result.get("third")!), 500_000);
  assert.equal(result.has("invalid"), false);
  assert.equal(snapshot[0].created_at, new Date(100_000).toISOString());
});

test("malformed start timestamps and missing scope are ignored", () => {
  reset();
  const record = useRecentBotActivity.getState().recordStart;
  for (const ts of [NaN, Infinity, -1, 0]) record(start("activity-first", ts));
  record(start("activity-first", 100, ""));
  record(start("", 100));
  assert.deepEqual(useRecentBotActivity.getState().byUser, {});
});
