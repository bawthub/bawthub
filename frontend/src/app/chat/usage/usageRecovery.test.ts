import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { hydrateActiveTurnsForDisplayedThreads } from "../useActiveTurnsReconcile";
import { useChatStore } from "../useChatStore";
import { handleTurnComplete } from "../useUnifiedEventStream";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { clearBotLiveTurnUsage, publishLiveTurnUsage, useComposerUsage } from "./liveTurnUsage";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
const measured = { input_tokens: 5000, cache_read_tokens: 125000, cache_creation_tokens: 0, output_tokens: 1234, usage_status: "partial" };
function Probe({ bot }: { bot: string }) {
  const selected = useComposerUsage(bot, useChatStore.getState().getBotState(bot).messages);
  return React.createElement("span", null, selected?.usage.cache_read_tokens ?? "unknown");
}
function shown(bot: string) { return renderToStaticMarkup(React.createElement(Probe, { bot })); }

for (const mode of ["missing", "live-race", "completion-race"] as const) {
  test(`reconnect usage recovery: ${mode}`, async () => {
    const bot = `recovery-${mode}`;
    const originalFetch = globalThis.fetch;
    __resetCurrentDisplayedThreadForTests();
    setCurrentDisplayedThread(bot, null);
    useChatStore.getState().setMessages(bot, [{ id: bot, role: "user", content: "Work", timestamp: 100 }]);
    let release!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { release = resolve; });
    globalThis.fetch = async () => pending;
    try {
      const hydration = hydrateActiveTurnsForDisplayedThreads();
      if (mode === "live-race") publishLiveTurnUsage({ botId: bot, turnId: bot, userMessageId: bot, model: null,
        usage: { ...measured, cache_read_tokens: 150000 }, updatedAt: Date.now() });
      if (mode === "completion-race") handleTurnComplete({ _type: "turn_complete", bot_id: bot, turn_id: bot, user_id: "fixture", status: "completed", ts: Date.now() / 1000 });
      release(Response.json({ turns: [
        { id: bot, bot_id: bot, trigger_message_id: bot, user_id: "fixture", created_at: new Date(100000).toISOString(), ended_at: null, token_usage: measured },
        { id: `${bot}-offscreen`, bot_id: bot, trigger_message_id: "other-thread-user", ended_at: null, token_usage: { ...measured, cache_read_tokens: 999999 } },
      ] }));
      await hydration;
      assert.match(shown(bot), mode === "missing" ? /125000/ : mode === "live-race" ? /150000/ : /unknown/);
    } finally {
      globalThis.fetch = originalFetch;
      clearBotLiveTurnUsage(bot);
      __resetCurrentDisplayedThreadForTests();
    }
  });
}
