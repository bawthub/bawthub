import assert from "node:assert/strict";
import test from "node:test";
import { useChatStore } from "../useChatStore";
import { reconcileTerminalStreamTurns } from "./reconcileTerminalStreamTurns";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "../threads/currentDisplayedThread";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const bot = "terminal-recovery-test";

test("a finished HTTP turn missed by SSE retires its tools and carries final usage", () => {
  __resetCurrentDisplayedThreadForTests();
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  const store = useChatStore.getState();
  store.addActiveTurn(bot, "finished");
  store.addActiveTurn(bot, "sibling");
  store.upsertMessage(bot, { id: "user", role: "user", content: "go", timestamp: 100 });
  store.upsertMessage(bot, { id: "assistant", role: "assistant", content: "done", timestamp: 101 });
  store.upsertToolCall(bot, "user", { turnId: "finished", messageId: "user", callId: "c1", name: "Bash", status: "pending" });
  store.upsertToolCall(bot, "user", { turnId: "sibling", messageId: "user", callId: "c2", name: "Read", status: "pending" });
  const usage = { input_tokens: 3833, cache_read_tokens: 117376, cache_creation_tokens: 0, output_tokens: 13112 };

  reconcileTerminalStreamTurns(bot, "operator", new Map([["user", "session-1"]]), [
    { id: "finished", status: "ok", ended_at: "2026-09-28T23:08:25Z", trigger_message_id: "user",
      assistant_message_id: "assistant", token_usage: usage },
    { id: "other-bot-turn", status: "ok", ended_at: "2026-09-28T23:08:25Z", trigger_message_id: "other" },
    { id: "sibling", status: "running", ended_at: null, trigger_message_id: "user" },
  ]);

  const result = useChatStore.getState();
  assert.deepEqual(result.activeTurnsByBot[bot], ["sibling"]);
  assert.equal(result.getBotState(bot).activityByMessageId.user.find((call) => call.callId === "c1")?.status, "interrupted");
  assert.equal(result.getBotState(bot).activityByMessageId.user.find((call) => call.callId === "c2")?.status, "pending");
  assert.equal(result.getBotState(bot).messages.find((m) => m.id === "assistant")?.content, "done");
  assert.equal(result.getBotState(bot).messages.find((m) => m.id === "assistant")?.tokenUsage?.cache_read_tokens, 117376);
  assert.equal(result.turnCompletions[`${bot}:finished`]?.status, "completed");
  assert.equal(result.turnCompletions[`${bot}:other-bot-turn`], undefined);
  reconcileTerminalStreamTurns(bot, "operator", new Map([["user", "session-1"]]), [
    { id: "finished", status: "ok", ended_at: "2026-09-28T23:08:25Z", trigger_message_id: "user" },
  ]);
  assert.equal(useChatStore.getState().getBotState(bot).messages.find((m) => m.id === "assistant")?.tokenUsage?.cache_read_tokens, 117376);
});

test("recovery respects the originating stream's session when another thread is displayed", () => {
  __resetCurrentDisplayedThreadForTests();
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  setCurrentDisplayedThread(bot, "visible-session");
  useChatStore.getState().addActiveTurn(bot, "offscreen");
  useChatStore.getState().upsertMessage(bot, { id: "visible-answer", role: "assistant", content: "not this turn", timestamp: 100 });
  reconcileTerminalStreamTurns(bot, "operator", new Map([["offscreen-user", "other-session"]]), [
    { id: "offscreen", status: "ok", ended_at: "2026-09-28T23:08:25Z",
      trigger_message_id: "offscreen-user", assistant_message_id: "visible-answer",
      token_usage: { input_tokens: 100, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 1 } },
  ]);
  const state = useChatStore.getState();
  assert.equal(state.activeTurnsByBot[bot], undefined);
  assert.equal(state.getBotState(bot).messages.find((m) => m.id === "visible-answer")?.tokenUsage, undefined);
  assert.equal(state.turnCompletions[`${bot}:offscreen`]?.status, "completed");
  __resetCurrentDisplayedThreadForTests();
});

test("a recovered failure carries its saved explanation, unless the log cut it short", () => {
  const texts: unknown[] = [];
  const listen = (event: Event) => texts.push((event as CustomEvent).detail.response_text);
  window.addEventListener("app:turn-complete", listen);
  const failed = (id: string, truncated: boolean) => {
    useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
    reconcileTerminalStreamTurns(bot, "operator", new Map([["user", null]]), [
      { id, status: "error", ended_at: "2026-09-28T23:08:25Z", trigger_message_id: "user",
        response_preview: "Model not answering", response_preview_truncated: truncated },
    ]);
  };
  failed("whole", false);
  failed("cut", true);
  window.removeEventListener("app:turn-complete", listen);
  assert.deepEqual(texts, ["Model not answering", undefined]);
});
