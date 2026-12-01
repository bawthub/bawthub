import assert from "node:assert/strict";
import test from "node:test";
import { watchNewConversationStart } from "./deferredNewConversation";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const target = { botId: "bot-a", userId: "alice", userMessageId: "user-new" };
const start = (botId: string, userId: string, messageId: string) => {
  window.dispatchEvent(new CustomEvent("app:turn-announced", { detail: {
    bot_id: botId, user_id: userId, trigger_message_id: messageId,
  } }));
};

test("queued /new waits for its exact bot, user, and trigger", () => {
  let moved = 0;
  const stop = watchNewConversationStart({ ...target, onStart: () => { moved++; } });
  try {
    start("other", "alice", "user-new");
    start("bot-a", "bob", "user-new");
    start("bot-a", "alice", "someone-else");
    assert.equal(moved, 0);
    start("bot-a", "alice", "user-new");
    start("bot-a", "alice", "user-new");
    assert.equal(moved, 1, "a repeated SSE start cannot navigate twice");
  } finally { stop(); }
});

test("watcher retirement reports one cleanup for start, terminal, and unmount", () => {
  for (const retire of ["start", "terminal", "unmount"] as const) {
    let stopped = 0;
    const stop = watchNewConversationStart({ ...target, onStart: () => {}, onStop: () => { stopped++; } });
    if (retire === "start") start("bot-a", "alice", "user-new");
    if (retire === "terminal") window.dispatchEvent(new CustomEvent("app:ordinary-delivery-terminal", { detail: {
      bot_id: "bot-a", user_id: "alice", user_message_id: "user-new", status: "FAILED",
    } }));
    if (retire === "unmount") stop();
    stop();
    assert.equal(stopped, 1, `${retire} must retire the watcher exactly once`);
  }
});

test("cancelled queue retires its deferred navigation", () => {
  let moved = 0;
  const stop = watchNewConversationStart({ ...target, onStart: () => { moved++; } });
  try {
    window.dispatchEvent(new CustomEvent("app:ordinary-delivery-terminal", { detail: {
      bot_id: "bot-a", user_id: "alice", user_message_id: "user-new", status: "CANCELLED",
    } }));
    start("bot-a", "alice", "user-new");
    assert.equal(moved, 0);
  } finally { stop(); }
});
