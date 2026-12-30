import assert from "node:assert/strict";
import test from "node:test";

import { commitServerOriginatedTurn } from "../commitServerOriginatedTurn";
import { consumeStreamDelivered, resetDeliveredStreams } from "../stream/deliveredStreams";
import { ADMISSION_LIMITS, __resetUnifiedEventAdmissionForTests, admitUnifiedEvent, turnWasShed } from "../stream/unifiedEventAdmission";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";

// TASK-2767: agent sends are queued, so their reply arrives only over unified
// SSE. A completed turn's authoritative text, committed under its own
// assistant id, proves the reply is whole: turn end must not reload history.
const BOT = "agent-bot";
const ASSISTANT = "6a1d3f2e-0b4c-4e5f-9a8b-7c6d5e4f3a2b";

function seed(partial: string, extra: Record<string, unknown> = {}) {
  resetDeliveredStreams();
  useChatStore.setState({ bots: {}, turnCompletions: {} });
  const store = useChatStore.getState();
  store.upsertMessage(BOT, { id: "u1", role: "user", content: "hi", timestamp: "2026-12-03T20:00:00.000Z" });
  useChatStore.setState((s) => ({
    bots: { ...s.bots, [BOT]: { ...s.getBotState(BOT), partialResponseByUserMsgId: { u1: partial }, ...extra } },
  }));
}

function completion(overrides: Partial<TurnCompleteEvent> = {}): TurnCompleteEvent {
  return {
    _type: "turn_complete", turn_id: "turn-delivery-u1", bot_id: BOT, user_id: "operator",
    status: "completed", end_reason: "stop", assistant_message_id: ASSISTANT,
    response_text: "The whole reply.", ts: 1_796_000_000, ...overrides,
  };
}

const row = () => useChatStore.getState().getBotState(BOT).messages.find((m) => m.id === ASSISTANT);

test("a completed queued turn whose live text matches the final text proves delivery", () => {
  seed("The whole reply.");
  commitServerOriginatedTurn(completion(), "u1");
  assert.equal(row()?.content, "The whole reply.");
  assert.equal(consumeStreamDelivered(BOT, ASSISTANT), true);
});

test("with no live partial, the committed final text proves delivery", () => {
  seed("");
  commitServerOriginatedTurn(completion(), "u1");
  assert.equal(row()?.content, "The whole reply.");
  assert.equal(consumeStreamDelivered(BOT, ASSISTANT), true);
});

test("a prefix partial (dropped deltas) is replaced by the final text (TASK-3178)", () => {
  seed("The whole");
  commitServerOriginatedTurn(completion(), "u1");
  assert.equal(row()?.content, "The whole reply.");
  assert.equal(consumeStreamDelivered(BOT, ASSISTANT), true);
});

test("a failed turn's text is not proof; turn end still reloads", () => {
  seed("partial");
  commitServerOriginatedTurn(completion({ status: "error", response_text: "partial\n\n⚠️ failed" }), "u1");
  assert.equal(consumeStreamDelivered(BOT, ASSISTANT), false);
});

test("a completion without final text proves nothing", () => {
  seed("only a prefix");
  commitServerOriginatedTurn(completion({ response_text: "" }), "u1");
  assert.equal(row()?.content, "only a prefix");
  assert.equal(consumeStreamDelivered(BOT, ASSISTANT), false);
});

test("an already committed prefix is repaired; other mismatches are repaired but prove nothing", () => {
  seed("");
  useChatStore.getState().upsertMessage(BOT, { id: ASSISTANT, role: "assistant", content: "The whole", timestamp: "2026-12-03T20:00:01.000Z" });
  commitServerOriginatedTurn(completion(), "u1");
  assert.equal(row()?.content, "The whole reply.", "TASK-3178: a committed prefix takes the final text");
  assert.equal(consumeStreamDelivered(BOT, ASSISTANT), true);
  useChatStore.getState().upsertMessage(BOT, { id: ASSISTANT, role: "assistant", content: "Something else", timestamp: "2026-12-03T20:00:01.000Z" });
  commitServerOriginatedTurn(completion(), "u1");
  assert.equal(row()?.content, "The whole reply.", "the final text is what history would show");
  assert.equal(consumeStreamDelivered(BOT, ASSISTANT), false);
  useChatStore.getState().upsertMessage(BOT, { id: ASSISTANT, role: "assistant", content: "The whole reply.", timestamp: "2026-12-03T20:00:01.000Z" });
  commitServerOriginatedTurn(completion(), "u1");
  assert.equal(consumeStreamDelivered(BOT, ASSISTANT), true);
});

test("a live reply lands below what the call voice said before it finished, whichever arrives first (TASK-4669)", () => {
  const at = Date.parse("2026-12-03T20:00:00.000Z") / 1000;
  const lines = [
    { id: "lv-check", role: "assistant" as const, content: "Let me check.", timestamp: at + 0.001 },
    { id: "lv-chat", role: "user" as const, content: "Nice weather.", timestamp: at + 5 },
    { id: "lv-after", role: "assistant" as const, content: "Anything else?", timestamp: at + 20 },
  ];
  const say = () => lines.forEach((line) => useChatStore.getState().upsertMessage(BOT, line));
  const commit = () => commitServerOriginatedTurn(completion({ ts: at + 10 }), "u1");
  for (const steps of [[say, commit], [commit, say]]) {
    seed("");
    steps.forEach((step) => step());
    assert.deepEqual(useChatStore.getState().getBotState(BOT).messages.map((m) => m.id),
      ["u1", "lv-check", "lv-chat", ASSISTANT, "lv-after"]);
  }
});

test("a turn for another thread commits nothing and proves nothing", async () => {
  const { setCurrentDisplayedThread } = await import("../threads/currentDisplayedThread");
  seed("x");
  setCurrentDisplayedThread(BOT, "thread-a");
  try {
    commitServerOriginatedTurn(completion({ session_id: "thread-b" }), "u1");
    assert.equal(row(), undefined);
    assert.equal(consumeStreamDelivered(BOT, ASSISTANT), false);
  } finally {
    setCurrentDisplayedThread(BOT, null);
  }
});

test("TASK-3178: a turn that lost events to the breaker gets its text but is never proven delivered", () => {
  __resetUnifiedEventAdmissionForTests();
  try {
    seed("The whole");
    const turn = "turn-delivery-u1";
    // Over the per-turn delta budget in one window: the tail is shed.
    for (let i = 0; i <= ADMISSION_LIMITS.perTurnDeltas + 1; i += 1) {
      admitUnifiedEvent({ _type: "reasoning_delta", bot_id: BOT, turn_id: turn, delta: `r${i}`, seq: i }, () => false, 1_000);
    }
    assert.equal(turnWasShed(BOT, turn), true);
    commitServerOriginatedTurn(completion(), "u1");
    assert.equal(row()?.content, "The whole reply.", "text still repaired");
    assert.equal(consumeStreamDelivered(BOT, ASSISTANT), false, "turn end recovers reasoning and tools from history");
  } finally {
    __resetUnifiedEventAdmissionForTests();
  }
});
