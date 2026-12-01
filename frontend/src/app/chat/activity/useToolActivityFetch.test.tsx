import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";

import { useToolActivityFetch, type ToolActivityFetchApi } from "./useToolActivityFetch";
import { useChatStore, type Message } from "../useChatStore";

test("stale tool-activity response does not write the store after scope switch", async () => {
  let api: ToolActivityFetchApi | null = null;
  function Harness() {
    api = useToolActivityFetch({
      selectedBot: "bot-stale",
      selectedUser: "",
      isAgentBotRef: { current: false },
      getPendingTurns: () => new Map(),
    });
    return null;
  }
  renderToString(<Harness />);
  useChatStore.getState().setActivity("bot-stale", { keep: [] });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ events: [] }), { status: 200 })) as typeof fetch;
  try {
    const history: Message[] = [{ id: "11111111-1111-4111-8111-111111111111", role: "user", content: "hi" } as Message];
    await api!.fetchToolActivity(history, false, false, [], () => false);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(Object.keys(useChatStore.getState().getBotState("bot-stale").activityByMessageId), ["keep"]);
});
