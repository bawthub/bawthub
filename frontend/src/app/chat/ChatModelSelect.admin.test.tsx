import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  localStorage: { configurable: true, value: window.localStorage }, sessionStorage: { configurable: true, value: window.sessionStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let admin = true;
mock.module("@/lib/useIsAdmin", { namedExports: { useIsAdmin: () => admin } });
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: { slug: "samplebot", endpoint_id: 1, default_model: "Sample" }, invalidateBots: async () => {} }) } });
mock.module("@/lib/useModels", { namedExports: { useModels: () => ({ invalidateModels: async () => {} }) } });
mock.module("@/app/models/useModelEndpoints", { namedExports: { useModelEndpoints: () => ({ data: [], isLoading: false, error: null }), fetchModelEndpoints: async () => [] } });
mock.module("@/app/models/AddModelDialog", { namedExports: { AddModelDialog: () => null } });
mock.module("./AnchoredChatActionsPanel", { namedExports: { useHoldMenuLayout: () => {} } });
mock.module("@/app/models/ModelSelect", { namedExports: { ModelSelect: ({ onAddModel }: { onAddModel?: () => void }) => onAddModel ? <button type="button">Add model</button> : <span>Pick only</span> } });

for (const isAdmin of [true, false]) {
  test(`the chat model picker ${isAdmin ? "offers" : "doesn't offer"} Add model to ${isAdmin ? "an admin" : "someone who can't add one"}`, async () => {
    admin = isAdmin;
    const { ChatModelSelect } = await import("./ChatModelSelect");
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><ChatModelSelect botSlug="samplebot" /></QueryClientProvider>));
    assert.match(host.textContent!, isAdmin ? /Add model/ : /Pick only/);
    await act(async () => root.unmount());
    host.remove();
  });
}
