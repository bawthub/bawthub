import assert from "node:assert/strict";
import test from "node:test";

import { commitServerOriginatedTurn, handleTurnStart } from "../commitServerOriginatedTurn";
import type { TurnCompleteEvent, TurnStartEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const bot_id = "order-fixture";
const store = () => useChatStore.getState();
const ids = () => store().getBotState(bot_id).messages.map((m) => `${m.role}:${m.content}`);

function start(turn: string, prompt: string, content: string, ts: number) {
  handleTurnStart({
    _type: "turn_start", bot_id, turn_id: turn, user_id: "operator", trigger_message_id: prompt,
    assistant_message_id: `${turn}-reply`, role: "user", content, ts,
  } as TurnStartEvent);
}
function finish(turn: string, prompt: string, text: string, ts: number) {
  store().setPartialResponse(bot_id, prompt, text);
  commitServerOriginatedTurn(
    { _type: "turn_complete", bot_id, turn_id: turn, user_id: "operator", status: "completed", ts } as TurnCompleteEvent, prompt,
  );
}

test("a message sent just before another bot's turn began shows below that turn, with its answer", () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  store().setMessages(bot_id, [{ id: "mine", role: "user", content: "question", timestamp: 100 }]);
  start("t1", "delivery", "from another bot", 101);
  finish("t1", "delivery", "report", 109);
  start("t2", "mine", "question", 110);
  finish("t2", "mine", "answer", 120);
  assert.deepEqual(ids(), ["user:from another bot", "assistant:report", "user:question", "assistant:answer"]);
});

test("a message nothing overtook keeps its place and time", () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  store().setMessages(bot_id, [{ id: "mine", role: "user", content: "question", timestamp: 100 }]);
  start("t2", "mine", "question", 102);
  assert.equal(store().getBotState(bot_id).messages[0].timestamp, 100);
});
