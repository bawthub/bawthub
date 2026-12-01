import assert from "node:assert/strict";
import test from "node:test";
import {
  mapToolEventsByHistoryMessages,
  mapToolEventsByMessageId,
  resolveToolStatus,
  mergeActivityCalls,
  upsertStreamingToolCall,
  type ToolCallEvent,
} from "./agentActivity";

import { useChatStore } from "../useChatStore";
import { normalizeRawToolCalls } from "../normalizeRawToolCalls";

const startedAt = "2026-09-27T10:00:00.000Z";
const event: ToolCallEvent = {
  turn_id: "turn-running", message_id: "user-1", created_at: startedAt,
  tool_calls: [{ name: "Bash", call_id: "call-1", status: "pending", result: null,
    started_at: Date.parse(startedAt) / 1000, arguments: { command: "sleep 270" } }],
};
const messages = [{ id: "user-1", role: "user" }];
const hydrate = (e = event) => mapToolEventsByHistoryMessages([e], messages)["user-1"];

test("refresh retains a persisted in-flight tool and its real start time", () => {
  for (const turn_ended_at of [undefined, null]) {
    const [call] = hydrate({ ...event, turn_ended_at });
    assert.equal(call.status, "pending");
    assert.equal(call.createdAt, startedAt);
    assert.equal(call.result, null);
  }
});

test("history catch-up does not falsely complete a live SSE card", () => {
  const live = upsertStreamingToolCall([], {
    messageId: "user-1", turnId: "turn-running", name: "Bash", callId: "call-1",
    status: "pending", createdAt: startedAt,
  });
  const merged = mergeActivityCalls(live, hydrate());
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, "pending");
});

test("terminal turn settles unfinished calls without inventing a result", () => {
  const [call] = hydrate({ ...event, turn_ended_at: "2026-09-27T10:04:30.000Z" });
  assert.equal(call.status, "interrupted");
  assert.equal(call.result, null);
});

test("tool completion during an active turn still wins", () => {
  const calls = hydrate({ ...event, tool_calls: [{ ...event.tool_calls![0], status: "completed", result: "done", duration_ms: 270000 }] });
  const merged = mergeActivityCalls(hydrate(), calls);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, "completed");
  assert.equal(merged[0].result, "done");
  assert.equal(merged[0].durationMs, 270000);
});

test("a stale pending snapshot cannot reopen a completed call, even with null output", () => {
  for (const result of [null, "", "done", false, 0]) {
    const done = hydrate({ ...event, tool_calls: [{ ...event.tool_calls![0], status: "completed", result }] });
    const [call] = mergeActivityCalls(done, hydrate());
    assert.equal(call.status, "completed");
    assert.equal(call.result, result);
  }
});

test("all history parsers retain interruption, including parent-only terminal metadata", () => {
  assert.equal(resolveToolStatus("interrupted", null), "interrupted");
  for (const terminal of [
    { ...event, turn_ended_at: startedAt },
    { ...event, tool_calls: [{ ...event.tool_calls![0], status: "interrupted" as const }] },
  ]) {
    const parsed = [hydrate(terminal)[0], mapToolEventsByMessageId([terminal])["user-1"][0],
      normalizeRawToolCalls({ turnId: "turn-running", messageId: "user-1", calls: terminal.tool_calls!, turnEndedAt: terminal.turn_ended_at })[0]];
    for (const call of parsed) {
      assert.equal(call.status, "interrupted");
      assert.equal(call.result, null);
      assert.notEqual(call.error, true);
    }
  }
});

test("interruption is sticky through stale starts/history, but a real late result wins", () => {
  const interrupted = hydrate({ ...event, turn_ended_at: startedAt });
  const pending = hydrate();
  assert.equal(mergeActivityCalls(interrupted, pending)[0].status, "interrupted");
  assert.equal(mergeActivityCalls(pending, interrupted)[0].status, "interrupted");
  const restarted = upsertStreamingToolCall(interrupted, { messageId: "user-1", name: "Bash", callId: "call-1", status: "pending" });
  assert.equal(restarted[0].status, "interrupted");
  const real = hydrate({ ...event, tool_calls: [{ ...event.tool_calls![0], status: "completed", result: "real late output" }] });
  const merged = mergeActivityCalls(interrupted, real);
  assert.equal(merged[0].status, "completed");
  assert.equal(merged[0].result, "real late output");
  assert.equal(mergeActivityCalls(merged, interrupted)[0].status, "completed");
});

test("store call-id upserts preserve interruption and accept an actual tool_end", () => {
  useChatStore.setState({ bots: {} });
  const store = useChatStore.getState();
  store.setActivity("test", { "user-1": hydrate({ ...event, turn_ended_at: startedAt }) });
  store.upsertToolCall("test", "user-1", { messageId: "user-1", callId: "call-1", status: "pending" });
  assert.equal(useChatStore.getState().getBotState("test").activityByMessageId["user-1"][0].status, "interrupted");
  store.updateToolCallByCallId("test", "call-1", { status: "completed", result: "actual result" });
  assert.equal(useChatStore.getState().getBotState("test").activityByMessageId["user-1"][0].status, "completed");
});

test("a stale history response cannot re-open new tool rows of a terminal parent", () => {
  useChatStore.setState({ bots: {}, turnCompletions: {} });
  const store = useChatStore.getState();
  store.recordTurnCompletion({ botId: "test", userId: "operator", turnId: "turn-running", status: "cancelled", ts: 200 });
  store.mergeActivity("test", { "user-1": hydrate() });
  assert.equal(useChatStore.getState().getBotState("test").activityByMessageId["user-1"][0].status, "interrupted");
  store.setActivity("test", { "user-1": hydrate() });
  assert.equal(useChatStore.getState().getBotState("test").activityByMessageId["user-1"][0].status, "interrupted");
});

test("terminal metadata does not settle tools from a different concurrent turn", () => {
  const other: ToolCallEvent = { ...event, turn_id: "turn-ended", message_id: "user-2",
    turn_ended_at: startedAt, tool_calls: [{ name: "Bash", call_id: "call-2", status: "pending" }] };
  const mapped = mapToolEventsByHistoryMessages([other, event], [...messages, { id: "user-2", role: "user" }]);
  assert.equal(mapped["user-2"][0].status, "interrupted");
  assert.equal(mapped["user-1"][0].status, "pending");
});
