import assert from "node:assert/strict";
import test from "node:test";

import { handleTurnStart } from "../commitServerOriginatedTurn";
import { handleToolStart } from "../unifiedToolEventHandlers";
import type { ToolStartEvent, TurnStartEvent } from "../unifiedEventTypes";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { useChatStore } from "../useChatStore";
import { mapToolEventsByHistoryMessages } from "./agentActivity";
import { toolActivityMessageRefs } from "./useToolActivityFetch";
import { turnToolCalls } from "../interleave";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const BOT = "test-tool-recovery";
const VISIBLE = "11111111-1111-4111-8111-111111111111";
const TRIGGER = "22222222-2222-4222-8222-222222222222";
const TURN = "turn-tool-recovery";
const TS = "2026-10-26T20:00:00.000Z";

function reset() {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  __resetCurrentDisplayedThreadForTests();
  useChatStore.getState().upsertMessage(BOT, { id: VISIBLE, role: "user", content: "other turn", timestamp: TS });
}

function start(): ToolStartEvent {
  return {
    _type: "tool_event", event: "tool_start", bot_id: BOT, user_id: "viewer",
    turn_id: TURN, trigger_message_id: TRIGGER, tool_name: "Bash", call_id: "call-recover",
    arguments: { command: "true" }, iteration: 1, ts: Date.parse(TS) / 1000,
  };
}

function announce(sessionId: string): TurnStartEvent {
  return {
    _type: "turn_start", bot_id: BOT, user_id: "viewer", turn_id: TURN,
    trigger_message_id: TRIGGER, assistant_message_id: "33333333-3333-4333-8333-333333333333",
    session_id: sessionId, role: "user", content: "work in this thread",
    ts: Date.parse(TS) / 1000,
  };
}

test("canonical tool_start before its user bubble stays recoverable by the matching thread", () => {
  reset();
  setCurrentDisplayedThread(BOT, "session-target");
  const warnings: unknown[][] = [];
  const oldWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    handleToolStart(start());
  } finally {
    console.warn = oldWarn;
  }
  let bot = useChatStore.getState().getBotState(BOT);
  assert.deepEqual(warnings, [], "an authoritative but unloaded trigger is not an orphan");
  assert.equal(bot.activityByMessageId[VISIBLE], undefined);
  assert.equal(bot.activityByMessageId[TRIGGER]?.[0]?.callId, "call-recover");

  handleTurnStart(announce("session-target"));
  bot = useChatStore.getState().getBotState(BOT);
  assert.equal(bot.messages.find((message) => message.id === TRIGGER)?.role, "user");
  assert.equal(bot.activityByMessageId[TRIGGER]?.[0]?.callId, "call-recover");
});

test("off-thread canonical activity survives legacy resume rekey and recovers on the correct thread", () => {
  reset();
  setCurrentDisplayedThread(BOT, "session-visible");
  handleTurnStart(announce("session-target"));
  handleToolStart(start());
  const store = useChatStore.getState();
  assert.equal(store.getBotState(BOT).messages.some((message) => message.id === TRIGGER), false);
  store.reKeyOrphanedActivity(BOT, new Set([VISIBLE]), VISIBLE);
  let bot = store.getBotState(BOT);
  assert.equal(bot.activityByMessageId[VISIBLE], undefined);
  assert.equal(bot.activityByMessageId[TRIGGER]?.[0]?.callId, "call-recover");

  // A scoped load replaces the previous thread. Its persisted record has the
  // same canonical trigger, and its message can now host the tool card.
  store.clearMessages(BOT);
  store.setMessages(BOT, [{ id: TRIGGER, role: "user", content: "work in this thread", timestamp: TS }]);
  const persisted = mapToolEventsByHistoryMessages([{
    message_id: TRIGGER, turn_id: TURN, created_at: TS, message_timestamp: Date.parse(TS) / 1000,
    tool_calls: [{ name: "Bash", call_id: "call-recover", status: "completed", result: "done" }],
  }], store.getBotState(BOT).messages);
  store.mergeActivity(BOT, persisted);
  bot = store.getBotState(BOT);
  assert.equal(bot.activityByMessageId[TRIGGER]?.[0]?.status, "completed");
  assert.equal(bot.activityByMessageId[VISIBLE], undefined);
});

test("pending trigger beyond the loaded page hydrates under its own canonical ID", () => {
  const event = {
    message_id: TRIGGER, turn_id: TURN, created_at: TS,
    tool_calls: [{ name: "Bash", call_id: "call-recover", status: "completed" as const, result: "done" }],
  };
  const history = [{ id: VISIBLE, role: "user" as const, content: "visible thread", timestamp: TS }];
  assert.deepEqual(mapToolEventsByHistoryMessages([event], history), {});
  const continuous = toolActivityMessageRefs(history, [TRIGGER], false);
  assert.deepEqual(continuous.queryIds, [VISIBLE, TRIGGER]);
  const recovered = mapToolEventsByHistoryMessages([event], continuous.references);
  assert.equal(recovered[TRIGGER]?.[0]?.callId, "call-recover");
  assert.equal(recovered[VISIBLE], undefined);

  const selected = toolActivityMessageRefs(history, [TRIGGER], true);
  assert.deepEqual(selected.queryIds, [VISIBLE], "selected thread excludes foreign pending IDs");
  assert.deepEqual(mapToolEventsByHistoryMessages([event], selected.references), {});
});

test("a loaded reply gets its cards while its prompt is on an older page (TASK-4863)", () => {
  const history = [{ id: VISIBLE, role: "assistant" as const, content: "done", timestamp: TS, replyToMessageId: TRIGGER }];
  for (const selectedThread of [false, true]) {
    const { queryIds, references } = toolActivityMessageRefs(history, [], selectedThread);
    assert.deepEqual(queryIds, [TRIGGER]);
    const cards = mapToolEventsByHistoryMessages([{
      message_id: TRIGGER, turn_id: TURN, created_at: TS,
      tool_calls: [{ name: "Bash", call_id: "call-older", status: "completed" as const }],
    }], references);
    assert.equal(turnToolCalls(history, 0, cards)?.[0]?.callId, "call-older");
  }
});

test("trimming a long chat keeps the cards of a reply whose prompt it drops (TASK-4863)", () => {
  reset();
  const store = useChatStore.getState();
  store.upsertToolCall(BOT, TRIGGER, { messageId: TRIGGER, turnId: TURN, callId: "call-older", name: "Read" });
  store.upsertToolCall(BOT, "dropped", { messageId: "dropped", turnId: "turn-dropped", callId: "call-dropped", name: "Read" });
  const at = (n: number) => Date.parse(TS) / 1000 + n;
  store.setMessages(BOT, [
    { id: "dropped", role: "user", content: "old", timestamp: at(0) },
    { id: TRIGGER, role: "user", content: "prompt", timestamp: at(1) },
    ...Array.from({ length: 210 }, (_, n) => ({ id: `row-${n}`, role: "user" as const, content: `row ${n}`, timestamp: at(n + 2) })),
    { id: "reply", role: "assistant", content: "done", timestamp: at(300), replyToMessageId: TRIGGER },
  ]);
  store.upsertMessage(BOT, { id: "newest", role: "user", content: "next", timestamp: at(301) });
  const bot = store.getBotState(BOT);
  assert.equal(bot.messages.some((message) => message.id === TRIGGER), false);
  assert.deepEqual(Object.keys(bot.activityByMessageId), [TRIGGER]);
});

test("completed turn-log-only history recovers canonical tools without pending IDs", () => {
  const history = [{ id: `${TURN}-user`, role: "user" as const, content: "synthetic turn" }];
  const { queryIds, references } = toolActivityMessageRefs(history, [], false);
  assert.deepEqual(queryIds, [], "completed synthetic rows use the bounded history fallback fetch");
  const recovered = mapToolEventsByHistoryMessages([{
    message_id: TRIGGER, turn_id: TURN, created_at: TS,
    tool_calls: [{ name: "Bash", call_id: "call-completed", status: "completed" as const }],
  }], references);
  assert.equal(recovered[`${TURN}-user`]?.[0]?.callId, "call-completed");
  assert.equal(recovered[TRIGGER], undefined, "the visible synthetic row hosts the card");
});

test("resume only rekeys the turn whose known mapping points to its target", () => {
  reset();
  const store = useChatStore.getState();
  store.upsertToolCall(BOT, "turn-mapped", { messageId: "turn-mapped", turnId: "turn-mapped", callId: "call-mapped", name: "Read" });
  store.upsertToolCall(BOT, "turn-other", { messageId: "turn-other", turnId: "turn-other", callId: "call-other", name: "Read" });
  store.setTurnMessageMapping(BOT, "turn-mapped", VISIBLE);
  store.setTurnMessageMapping(BOT, "turn-other", TRIGGER);
  store.reKeyOrphanedActivity(BOT, new Set([VISIBLE]), VISIBLE);
  const activity = store.getBotState(BOT).activityByMessageId;
  assert.equal(activity[VISIBLE]?.[0]?.callId, "call-mapped");
  assert.equal(activity["turn-other"]?.[0]?.callId, "call-other");
});
