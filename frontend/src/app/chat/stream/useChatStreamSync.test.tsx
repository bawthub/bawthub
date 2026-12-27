import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { emitAppResync } from "@/lib/appResync";
import { enterServerOutage, resetServerOutage } from "../../notifications/serverOutage";
import { useChatStreamSync,type UseChatStreamSyncArgs } from "./useChatStreamSync";
import { useChatStore } from "../useChatStore";
import type { ActiveStream, ChatStreamContextValue } from "./ChatStreamContext";

const browser = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: browser },
  document: { configurable: true, value: browser.document },
  CustomEvent: { configurable: true, value: browser.CustomEvent },
  requestAnimationFrame: { configurable: true, value: () => 0 },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const stream = (botId: string, id: string, status: ActiveStream["status"]) => ({
  botId, userMessageId: id, assistantMessageId: `${id}-reply`, status, content: "", error: null, warnings: [],
  pendingActivity: {}, userMessage: { id, role: "user", content: "hello", timestamp: 1 },
}) as unknown as ActiveStream;

/** An empty chat pane whose streams the test sets. */
async function openPane(agent: boolean, loadRecentHistory: () => Promise<void> = async () => {}) {
  const { createRoot } = await import("react-dom/client");
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  let pendingWipes = 0;
  const args: Omit<UseChatStreamSyncArgs, "selectedBot" | "selectedBotStreams"> = {
    selectedUser: "viewer", messages: [], loadRecentHistory, isAgentBotRef: { current: agent },
    chatStream: { clearStream: () => {} } as unknown as ChatStreamContextValue,
    setIsLoading: () => {}, followBottom: () => {},
    setPendingActivityByMessageId: (next) => { if (typeof next !== "function") pendingWipes += 1; },
  };
  function Pane({ bot, streams }: { bot: string; streams: ActiveStream[] }) {
    useChatStreamSync({ ...args, selectedBot: bot, selectedBotStreams: streams });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  return {
    show: (streams: ActiveStream[], bot = "bot-a") => act(async () => root.render(<Pane bot={bot} streams={streams} />)),
    close: () => act(async () => root.unmount()),
    wipes: () => pendingWipes,
  };
}

/** Renders the pane, ends the "first" send, then lets `during` run while the clean-up waits on the server. */
async function settleWhile(t: test.TestContext, during: (show: (streams: ActiveStream[], bot?: string) => Promise<void>) => Promise<void>,
  { agent = false, error = null, turns = [] }: { agent?: boolean; error?: string | null; turns?: object[] } = {}) {
  const { show, close, wipes } = await openPane(agent);
  let answer!: () => void;
  const held = new Promise<void>((resolve) => { answer = resolve; });
  t.mock.method(globalThis, "fetch", async () => { await held; return Response.json({ turns }); });
  await show([stream("bot-a", "first", "streaming")]);
  await show([error ? { ...stream("bot-a", "first", "error"), error } : stream("bot-a", "first", "idle")]);
  await during(show);
  await act(async () => { answer(); await new Promise((resolve) => setTimeout(resolve, 10)); });
  await close();
  return wipes();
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

for (const agent of [true, false]) {
  for (const [ending, turns, errors] of [
    ["finished", [{ id: "turn", status: "ok", ended_at: "2026-01-01T00:00:00Z", trigger_message_id: "first" }], 0],
    ["is still running", [{ id: "turn", status: "streaming", trigger_message_id: "first" }], 0],
    ["never started", [], 1],
  ] as const) {
    test(`${agent ? "an agent" : "a plain"} reply cut off by a lost network waits for the server: its turn ${ending}`, async (t) => {
      const errorRows = () => useChatStore.getState().getBotState("bot-a").messages.filter((m) => m.id === "error-first").length;
      const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      t.after(resetServerOutage);
      const pane = await openPane(agent, async () => {
        if (ending !== "never started") {
          useChatStore.getState().upsertMessage("bot-a", { id: "first-reply", role: "assistant", content: "The whole reply.", timestamp: 2 });
        }
      });
      let online = false;
      t.mock.method(globalThis, "fetch", async () => {
        if (!online) { enterServerOutage("/api/chat/turn-logs"); throw new TypeError("Load failed"); }
        return Response.json({ turns });
      });
      await pane.show([stream("bot-a", "first", "streaming")]);
      await pane.show([{ ...stream("bot-a", "first", "error"), error: "Load failed" }]);
      await tick();
      assert.equal(errorRows(), 0, "nothing is known while the server can't be reached");
      online = true;
      await act(async () => emitAppResync({ reason: "online", gapMs: 5000 }));
      await tick();
      assert.equal(errorRows(), errors);
      await pane.close();
    });
  }
}
