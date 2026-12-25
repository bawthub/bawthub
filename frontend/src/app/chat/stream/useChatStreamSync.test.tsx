import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { useChatStreamSync, type UseChatStreamSyncArgs } from "./useChatStreamSync";
import { useChatStore } from "../useChatStore";
import type { ActiveStream, ChatStreamContextValue } from "./ChatStreamContext";

const browser = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: browser },
  document: { configurable: true, value: browser.document },
  requestAnimationFrame: { configurable: true, value: () => 0 },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const stream = (botId: string, id: string, status: ActiveStream["status"]) => ({
  botId, userMessageId: id, assistantMessageId: `${id}-reply`, status, content: "", error: null, warnings: [],
  pendingActivity: {}, userMessage: { id, role: "user", content: "hello", timestamp: 1 },
}) as unknown as ActiveStream;

/** Renders the pane, ends the "first" send, then lets `during` run while the clean-up waits on the server. */
async function settleWhile(t: test.TestContext, during: (show: (streams: ActiveStream[], bot?: string) => Promise<void>) => Promise<void>,
  { agent = false, error = null, turns = [] }: { agent?: boolean; error?: string | null; turns?: object[] } = {}) {
  const { createRoot } = await import("react-dom/client");
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  let answer!: () => void;
  const held = new Promise<void>((resolve) => { answer = resolve; });
  t.mock.method(globalThis, "fetch", async () => { await held; return Response.json({ turns }); });
  let pendingWipes = 0;
  const args: Omit<UseChatStreamSyncArgs, "selectedBot" | "selectedBotStreams"> = {
    selectedUser: "viewer", messages: [], loadRecentHistory: async () => {}, isAgentBotRef: { current: agent },
    chatStream: { clearStream: () => {} } as unknown as ChatStreamContextValue,
    setIsLoading: () => {}, followBottom: () => {},
    setPendingActivityByMessageId: (next) => { if (typeof next !== "function") pendingWipes += 1; },
  };
  function Pane({ bot, streams }: { bot: string; streams: ActiveStream[] }) {
    useChatStreamSync({ ...args, selectedBot: bot, selectedBotStreams: streams });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (streams: ActiveStream[], bot = "bot-a") => act(async () => root.render(<Pane bot={bot} streams={streams} />));
  await show([stream("bot-a", "first", "streaming")]);
  await show([error ? { ...stream("bot-a", "first", "error"), error } : stream("bot-a", "first", "idle")]);
  await during(show);
  await act(async () => { answer(); await new Promise((resolve) => setTimeout(resolve, 10)); });
  await act(async () => root.unmount());
  return pendingWipes;
}

const activeId = (bot: string) => useChatStore.getState().getBotState(bot).activeStreamMessageId;

test("a finished send clears its own loading state", async (t) => {
  const wipes = await settleWhile(t, async () => {});
  assert.equal(activeId("bot-a"), null);
  assert.equal(wipes, 1);
});

test("a send made during the clean-up keeps its loading state", async (t) => {
  const wipes = await settleWhile(t, (show) => show([stream("bot-a", "second", "streaming")]));
  assert.equal(activeId("bot-a"), "second");
  assert.equal(wipes, 0);
});

test("switching bots during the clean-up leaves the new pane alone", async (t) => {
  const wipes = await settleWhile(t, (show) => show([stream("bot-b", "other", "streaming")], "bot-b"));
  assert.equal(activeId("bot-b"), "other");
  assert.equal(activeId("bot-a"), null);
  assert.equal(wipes, 0);
});

for (const [name, leaveTo, turns, shown] of [
  ["switching bots keeps a failed send's error in its own chat", "bot-b", [], true],
  ["switching bots shows no error when the reply was saved", "bot-b", [{ id: "turn", status: "ok", trigger_message_id: "first", response_preview: "Done" }], false],
  ["staying on the bot shows the failed send's error", "bot-a", [], true],
] as const) {
  test(name, async (t) => {
    await settleWhile(t, (show) => show(leaveTo === "bot-a" ? [] : [stream("bot-b", "other", "streaming")], leaveTo), {
      agent: true, error: "Bad Gateway (502)", turns: [...turns],
    });
    const errors = (bot: string) => useChatStore.getState().getBotState(bot).messages.filter((m) => m.id === "error-first").length;
    assert.equal(errors("bot-a"), shown ? 1 : 0);
    assert.equal(errors("bot-b"), 0);
  });
}
