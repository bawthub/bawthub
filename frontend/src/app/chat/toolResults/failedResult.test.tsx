import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import type { ToolActivityCall } from "../activity/agentActivity";
import { ChatPaneBotContext } from "../chatPaneBot";
import { useAppStore } from "@/lib/useAppStore";
import { useParsedToolResult } from "./ToolResultParts";
import { useSensedToolResult } from "./useSensedToolResult";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const call = {
  name: "unrendered_tool", status: "completed", result: "{\"items\": [", arguments: {},
  resultMeta: { recordId: 71, previewChars: 11, totalChars: 500, complete: false, available: true },
} as unknown as ToolActivityCall;
const parse = () => null;

function Generic() {
  return <p data-generic>{useSensedToolResult(call).kind}</p>;
}

/** A readable card: loading, then its generic body when the result can't be read. */
function Card() {
  return useParsedToolResult(call, parse).loading ? <p data-loading /> : <Generic />;
}

for (const status of [404, 500]) {
  test(`a tool result that fails with ${status} is requested once, then its card shows the preview`, async (t) => {
    let requests = 0;
    t.mock.method(globalThis, "fetch", async () => { requests++; return new Response("{}", { status }); });
    useAppStore.setState({ selectedUser: "sample-user" });
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    const root = createRoot(host);
    const client = new QueryClient();
    const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 2)); });
    const show = (key: string) => act(async () => root.render(
      <QueryClientProvider client={client}><ChatPaneBotContext.Provider value="sample-bot"><Card key={key} /></ChatPaneBotContext.Provider></QueryClientProvider>));
    await show("first");
    await settle();
    assert.equal(requests, 1);
    assert.ok(host.querySelector("[data-generic]"), "the fallback body stays");
    await show("again"); // coming back to the chat
    await settle();
    assert.equal(requests, 1, "a remounted card does not ask again");
    await act(async () => root.unmount());
    client.clear();
  });
}
