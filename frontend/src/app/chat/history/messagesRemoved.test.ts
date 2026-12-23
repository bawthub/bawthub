import assert from "node:assert/strict";
import test from "node:test";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

import type { ToolActivityCall } from "../activity/agentActivity";
import { useChatStore } from "../useChatStore";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { MESSAGES_REMOVED_WINDOW_EVENT } from "./messagesRemoved";

const bot = "sample-bot";
const call = (messageId: string, turnId: string) => ({ key: `${messageId}-${turnId}`, messageId, turnId }) as ToolActivityCall;
const say = (id: string, role: "user" | "assistant", second: number) =>
  ({ id, role, content: id, timestamp: `2026-01-15T12:00:0${second}Z` });
const removed = (message_ids: string[], turn_id: string | null = null, bot_id = bot) =>
  dispatchUnifiedEvent(JSON.stringify({ _type: "messages_removed", bot_id, user_id: "sample-user", message_ids, turn_id }));

function seed() {
  useChatStore.setState({ bots: {} });
  const store = useChatStore.getState();
  store.setMessages(bot, [say("q1", "user", 1), say("a1", "assistant", 2), say("q2", "user", 3),
    say("s2", "user", 4), say("a2", "assistant", 5), say("q3", "user", 6)]);
  store.setActivity(bot, { q1: [call("q1", "t1")], q2: [call("q2", "t2")], q3: [] });
}
const state = () => useChatStore.getState().bots[bot];

test("a wiped turn leaves an open chat with its tool calls; neighbours stay the same objects", () => {
  seed();
  const before = state();
  removed(["q2", "s2", "a2"], "t2");
  assert.deepEqual(state().messages.map((m) => m.id), ["q1", "a1", "q3"]);
  assert.equal(state().messages[0], before.messages[0]);
  assert.deepEqual(Object.keys(state().activityByMessageId), ["q1", "q3"]);
  assert.equal(state().activityByMessageId.q1, before.activityByMessageId.q1);
});

test("a kept prompt loses only the wiped turn's tool calls", () => {
  seed();
  useChatStore.getState().setActivity(bot, { q2: [call("q2", "t2"), call("q2", "t2-retry")] });
  removed(["a2"], "t2");
  assert.deepEqual(state().activityByMessageId.q2.map((c) => c.turnId), ["t2-retry"]);
  assert.ok(state().messages.some((m) => m.id === "q2"));
});

test("ids this window doesn't hold change nothing, and other views still hear of them", () => {
  seed();
  const heard: Event[] = [];
  window.addEventListener(MESSAGES_REMOVED_WINDOW_EVENT, (event) => heard.push(event));
  const before = state();
  removed(["elsewhere"]);
  removed(["elsewhere"], null, "other-bot");
  assert.equal(state(), before);
  assert.equal(useChatStore.getState().bots["other-bot"], undefined);
  assert.equal(heard.length, 2);
});
