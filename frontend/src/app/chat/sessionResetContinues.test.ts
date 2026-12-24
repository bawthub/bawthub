import assert from "node:assert/strict";
import test from "node:test";

import { handleTurnStart } from "./commitServerOriginatedTurn";
import { SESSION_RESET_SETTLE_MS, handleSessionReset } from "./useUnifiedEventStream";
import { useChatStore } from "./useChatStore";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const botId = "session-reset-continues-test";

function resetStore(): void {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {}, liveChangedFilesByBot: {} });
}

function startTurn(id: string, promptId: string, content: string, sessionId: string): void {
  handleTurnStart({
    _type: "turn_start", turn_id: id, trigger_message_id: promptId, bot_id: botId, user_id: "operator",
    session_id: sessionId, role: "user", content, ts: 100,
  });
  useChatStore.getState().setPartialResponse(botId, promptId, `reply to ${promptId}`);
}

function resetAndCapture(): { endedTurnIds?: string[] } {
  let detail: { endedTurnIds?: string[] } = {};
  const listener = (event: Event) => { detail = (event as CustomEvent).detail; };
  window.addEventListener("app:session-reset", listener);
  try {
    handleSessionReset({ _type: "session_reset", bot_id: botId, user_id: "operator", ts: 300 });
  } finally {
    window.removeEventListener("app:session-reset", listener);
  }
  return detail;
}

for (const prompt of ["count to eighty", "/new count to eighty"]) {
  test(`TASK-3955 a reset keeps the turn that answers "${prompt}" in the new session`, (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    resetStore();
    startTurn("turn-dead", "prompt-dead", "earlier", "sess-old");
    startTurn("turn-live", "prompt-live", prompt, "sess-new");

    assert.deepEqual(resetAndCapture().endedTurnIds, ["turn-dead"]);
    t.mock.timers.tick(SESSION_RESET_SETTLE_MS);

    const bot = useChatStore.getState().getBotState(botId);
    assert.deepEqual(bot.partialResponseByUserMsgId, { "prompt-live": "reply to prompt-live" });
    assert.ok(bot.partialStartedAtByUserMsgId["prompt-live"], "the typing row stays");
    assert.equal(bot.turnToMessageId["turn-live"], "prompt-live");
    assert.deepEqual(useChatStore.getState().activeTurnsByBot[botId], ["turn-live"]);
  });
}

test("TASK-3955 a message queued behind a bare /new survives its reset", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  resetStore();
  startTurn("turn-new", "prompt-new", "/new", "sess-new");
  startTurn("turn-next", "prompt-next", "next question", "sess-new");

  assert.deepEqual(resetAndCapture().endedTurnIds, ["turn-new"]);
  t.mock.timers.tick(SESSION_RESET_SETTLE_MS);

  assert.deepEqual(useChatStore.getState().activeTurnsByBot[botId], ["turn-next"]);
  assert.equal(
    useChatStore.getState().getBotState(botId).partialResponseByUserMsgId["prompt-next"], "reply to prompt-next");
});

test("TASK-3955 a bare /new still ends every turn", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  resetStore();
  startTurn("turn-dead", "prompt-dead", "earlier", "sess-old");
  startTurn("turn-new", "prompt-new", "/new", "sess-new");

  assert.equal(resetAndCapture().endedTurnIds, undefined);
  t.mock.timers.tick(SESSION_RESET_SETTLE_MS);

  assert.equal(useChatStore.getState().activeTurnsByBot[botId], undefined);
  assert.deepEqual(useChatStore.getState().getBotState(botId).partialResponseByUserMsgId, {});
});
