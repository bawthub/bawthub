import assert from "node:assert/strict";
import test from "node:test";
import { handleTurnStart } from "./commitServerOriginatedTurn";
import { handleTurnComplete } from "./useUnifiedEventStream";
import { useChatStore } from "./useChatStore";
import { setCurrentDisplayedThread, __resetCurrentDisplayedThreadForTests } from "./threads/currentDisplayedThread";
import type { TurnStartEvent } from "./unifiedEventTypes";
import { assistantFollowUpUserIds } from "./assistantFollowUps";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
const botId = "approval-projection-test";

for (const first of ["parent", "approval"] as const) {
  test(`mounted finalizer clears cache: ${first} completes first without orphaning either reply`, () => {
    reset();
    handleTurnStart(start({ turn_id: "parent-turn", trigger_message_id: "parent-user", assistant_message_id: "parent-assistant", ts: 90 }));
    handleTurnStart(start());
    const store = useChatStore.getState();
    store.mergePartialResponse(botId, "parent-user", 0, "Parent reply");
    store.mergePartialResponse(botId, "approval-user", 0, "Approval reply");
    store.mergePartialReasoning(botId, "approval-user", 0, "Approval reasoning");
    const listener = (event: Event) => {
      const turnId = (event as CustomEvent).detail.turn_id;
      const userId = store.getBotState(botId).turnToMessageId[turnId];
      // Same synchronous cache retirement as mounted useTurnComplete.
      store.clearPartialResponse(botId, userId);
    };
    window.addEventListener("app:turn-complete", listener);
    try {
      const order = first === "parent" ? ["parent", "approval"] : ["approval", "parent"];
      for (const [index, name] of order.entries()) {
        handleTurnComplete({ _type: "turn_complete", bot_id: botId, user_id: "operator", session_id: "session", turn_id: `${name}-turn`, status: "completed", ts: 110 + index });
        const state = store.getBotState(botId);
        const reply = state.messages.find((m) => m.id === `${name}-assistant`);
        assert.equal(reply?.content, name === "parent" ? "Parent reply" : "Approval reply");
        assert.equal(reply?.replyToMessageId, `${name}-user`);
        if (index === 0) {
          const remaining = order[1];
          assert.ok(state.partialResponseByUserMsgId[`${remaining}-user`]);
          assert.equal(assistantFollowUpUserIds(state.messages).has(`${remaining}-user`), false);
        }
      }
      const state = store.getBotState(botId);
      assert.deepEqual(state.messages.map((m) => m.id), ["parent-user", "parent-assistant", "approval-user", "approval-assistant"]);
      assert.equal(state.messages.find((m) => m.id === "approval-assistant")?.reasoning, "Approval reasoning");
      assert.deepEqual(state.partialResponseByUserMsgId, {});
    } finally { window.removeEventListener("app:turn-complete", listener); }
  });
}

test("a late parent reply beside the approval user never counts as the approval response", () => {
  const messages = [
    { id: "parent", role: "user" as const, content: "request" },
    { id: "approval", role: "user" as const, content: "approved" },
    { id: "parent-reply", role: "assistant" as const, content: "waiting", replyToMessageId: "parent" },
  ];
  assert.deepEqual([...assistantFollowUpUserIds(messages)], ["parent"]);
  // History from before explicit reply links keeps the adjacency fallback.
  assert.deepEqual([...assistantFollowUpUserIds(messages.map((m) => ({ ...m, replyToMessageId: undefined })))], ["approval"]);
});
test("a starting reminder brings its origin, and a synthesized start never clears it", () => {
  reset();
  const scheduler = { schedule_id: "s", occurrence_id: "r", scheduled_for: "2026-01-01T00:00:00+00:00", for_user: true };
  handleTurnStart(start({ scheduler }));
  handleTurnStart(start());
  assert.deepEqual(useChatStore.getState().getBotState(botId).messages[0].scheduler, scheduler);
});
function reset() {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(botId, "session");
}
function start(overrides: Partial<TurnStartEvent> = {}): TurnStartEvent {
  return { _type: "turn_start", bot_id: botId, user_id: "operator", session_id: "session",
    turn_id: "approval-turn", trigger_message_id: "approval-user",
    assistant_message_id: "approval-assistant", role: "user", content: "[The user APPROVED the Bash action]",
    ts: 100, ...overrides };
}

test("approval start projects a zero-content turn and notifies local trackers without DB refresh", () => {
  reset();
  let observed: TurnStartEvent | undefined;
  const listener = (event: Event) => {
    observed = (event as CustomEvent<TurnStartEvent>).detail;
    const state = useChatStore.getState().getBotState(botId);
    assert.equal(state.turnToMessageId[observed.turn_id], "approval-user");
    assert.ok(state.messages.some((m) => m.id === "approval-user"));
    assert.equal(state.partialStartedAtByUserMsgId["approval-user"], 100_000);
  };
  window.addEventListener("app:turn-start", listener);
  try { handleTurnStart(start()); } finally { window.removeEventListener("app:turn-start", listener); }
  assert.equal(observed?.turn_id, "approval-turn");
});

test("wrong-thread approval start never signals the visible pending tracker or seeds its clock", () => {
  reset();
  let notifications = 0;
  const listener = () => { notifications++; };
  window.addEventListener("app:turn-start", listener);
  try { handleTurnStart(start({ session_id: "other-session" })); }
  finally { window.removeEventListener("app:turn-start", listener); }
  assert.equal(notifications, 0);
  assert.deepEqual(useChatStore.getState().getBotState(botId).partialStartedAtByUserMsgId, {});
});

test("parent completion preserves the approval stream; approval completion retires it", () => {
  reset();
  handleTurnStart(start({ turn_id: "parent-turn", trigger_message_id: "parent-user", assistant_message_id: "parent-assistant", ts: 90 }));
  handleTurnStart(start());
  const store = useChatStore.getState();
  store.mergePartialResponse(botId, "approval-user", 0, "Live approval reply");
  handleTurnComplete({ _type: "turn_complete", bot_id: botId, user_id: "operator", session_id: "session", turn_id: "parent-turn", status: "completed", ts: 101 });
  let state = useChatStore.getState().getBotState(botId);
  assert.equal(state.partialStartedAtByUserMsgId["approval-user"], 100_000);
  assert.equal(state.partialResponseByUserMsgId["approval-user"], "Live approval reply");
  assert.deepEqual(useChatStore.getState().activeTurnsByBot[botId], ["approval-turn"]);
  handleTurnComplete({ _type: "turn_complete", bot_id: botId, user_id: "operator", session_id: "session", turn_id: "approval-turn", status: "completed", ts: 110 });
  state = useChatStore.getState().getBotState(botId);
  assert.equal(state.messages.find((m) => m.id === "approval-assistant")?.content, "Live approval reply");
  assert.equal(state.partialStartedAtByUserMsgId["approval-user"], undefined);
});
