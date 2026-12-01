import assert from "node:assert/strict";
import test from "node:test";

import { handleToolEnd, handleToolExecuting, handleToolStart } from "../unifiedToolEventHandlers";
import type { ToolExecutingEvent, ToolStartEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";
import { isToolQueued, sourceTimestampToIso, toolRunDurationMs, toolRunStartIso } from "./toolTiming";
import { mapToolEventsByMessageId, mapToolEventsByHistoryMessages, type ToolCallItem } from "./agentActivity";
import { normalizeRawToolCalls } from "../normalizeRawToolCalls";

// TASK-1095 #3: a tool queued behind a foreground sub-agent is "queued", not
// "running", and its duration excludes the queue wait.
const BOT = "snark";
const MSG = "msg-exec-timing";
const TURN = "turn-exec-timing";

function reset(): void {
  useChatStore.setState({ bots: {} });
  useChatStore.getState().upsertMessage(BOT, { id: MSG, role: "user", content: "go", timestamp: new Date(0).toISOString() });
}

function start(id: string, ts: number, execTracked: boolean): ToolStartEvent {
  return {
    _type: "tool_event", event: "tool_start", turn_id: TURN, trigger_message_id: MSG, bot_id: BOT,
    user_id: "operator", tool_name: "Read", arguments: {}, call_id: `call-${id}`, tool_use_id: `tu-${id}`,
    iteration: 1, ts, ...(execTracked ? { exec_tracked: true } : {}),
  };
}

function executing(id: string, ts: number): ToolExecutingEvent {
  return { _type: "tool_event", event: "tool_executing", turn_id: TURN, bot_id: BOT, tool_name: "Read",
    call_id: `call-${id}`, tool_use_id: `tu-${id}`, ts };
}

function call(id: string) {
  return useChatStore.getState().getBotState(BOT).activityByMessageId[MSG].find((c) => c.toolUseId === `tu-${id}`)!;
}

test("tracked call is queued until execution, then its duration excludes the wait", () => {
  reset();
  handleToolStart(start("a", 100, true));
  assert.equal(isToolQueued(call("a")), true);

  handleToolExecuting(executing("a", 160));
  handleToolExecuting(executing("a", 170)); // first stamp wins
  assert.equal(isToolQueued(call("a")), false);
  assert.equal(toolRunStartIso(call("a")), new Date(160_000).toISOString());

  handleToolEnd({ _type: "tool_event", event: "tool_end", turn_id: TURN, trigger_message_id: MSG, bot_id: BOT,
    user_id: "operator", tool_name: "Read", call_id: "call-a", tool_use_id: "tu-a", result: "ok", iteration: 1, ts: 165 });
  assert.equal(call("a").durationMs, 5000);
});

test("untracked backends never show queued and keep emit-time durations", () => {
  reset();
  handleToolStart(start("b", 100, false));
  assert.equal(isToolQueued(call("b")), false);
  handleToolEnd({ _type: "tool_event", event: "tool_end", turn_id: TURN, trigger_message_id: MSG, bot_id: BOT,
    user_id: "operator", tool_name: "Read", call_id: "call-b", tool_use_id: "tu-b", result: "ok", iteration: 1, ts: 103 });
  assert.equal(call("b").durationMs, 3000);
});

test("executing for an unknown call never creates a card", () => {
  reset();
  handleToolExecuting(executing("ghost", 1));
  assert.equal(useChatStore.getState().getBotState(BOT).activityByMessageId[MSG], undefined);
});

for (const [path, normalize] of Object.entries({
  history: (raw: ToolCallItem) => mapToolEventsByMessageId([{
    turn_id: TURN, message_id: MSG, tool_calls: [raw],
  }])[MSG][0],
  matchedHistory: (raw: ToolCallItem) => mapToolEventsByHistoryMessages([{
    turn_id: TURN, message_id: MSG, tool_calls: [raw],
  }], [{ id: MSG, role: "user", timestamp: 100 }])[MSG][0],
  catchup: (raw: ToolCallItem) => normalizeRawToolCalls({ turnId: TURN, messageId: MSG, calls: [raw] })[0],
})) {
  test(`${path}: explicit tracking survives reload and transitions queued → running → done`, () => {
    const raw: ToolCallItem = { call_id: "hydrated", name: "Read", started_at: 100,
      exec_tracked: true, exec_started_at: null, status: "pending" };
    const queued = normalize(raw);
    assert.equal(queued.execTracked, true);
    assert.equal(isToolQueued(queued), true);
    assert.equal(queued.executingAt, undefined);
    const running = normalize({ ...raw, exec_started_at: 160 });
    assert.equal(isToolQueued(running), false);
    assert.equal(toolRunStartIso(running), new Date(160_000).toISOString());
    assert.equal(toolRunDurationMs(running, 165), 5000);
    const done = normalize({ ...raw, exec_started_at: 160, status: "completed", result: "ok", duration_ms: 5000 });
    assert.equal(done.status, "completed");
    assert.equal(isToolQueued(done), false);
    assert.equal(done.durationMs, 5000);
  });

  test(`${path}: absent/false tracking stays running; terminal calls never queue`, () => {
    const raw: ToolCallItem = { call_id: "legacy", name: "Read", started_at: 100,
      exec_started_at: null, status: "pending" };
    for (const exec_tracked of [undefined, false]) {
      const legacy = normalize({ ...raw, exec_tracked });
      assert.equal(isToolQueued(legacy), false);
      assert.equal(toolRunStartIso(legacy), new Date(100_000).toISOString());
    }
    for (const status of ["completed", "interrupted"] as const) {
      assert.equal(isToolQueued(normalize({ ...raw, exec_tracked: true, status })), false);
    }
  });
}

test("timestamp helpers accept epoch seconds, ms and strings", () => {
  assert.equal(sourceTimestampToIso(1), new Date(1000).toISOString());
  assert.equal(sourceTimestampToIso(20_000_000_000), new Date(20_000_000_000).toISOString());
  assert.equal(sourceTimestampToIso(null), null);
  assert.equal(sourceTimestampToIso("nope"), null);
  assert.equal(toolRunDurationMs({ createdAt: "bad" }, 5), undefined);
});
