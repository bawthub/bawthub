import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { create } from "zustand";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

// The real hook, bot writer and preferences provider; the network and the app
// store are stand-ins, and Sync applies the saved bot as AppPreferencesSync does.
const win = new Window({ url: "http://localhost/chat/history" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
type Store = { selectedUser: string; selectedBot: string; setSelectedBot: (bot: string) => void };
const useAppStore = create<Store>((set) => ({
  selectedUser: "a", selectedBot: "", setSelectedBot: (selectedBot) => set({ selectedBot }),
}));
mock.module("@/lib/useAppStore", { namedExports: { useAppStore } });

let landPrefs: (saved: string) => void = () => {};
globalThis.fetch = ((url: string, init?: RequestInit) => {
  if (String(url).includes("/api/preferences") && !init?.method) {
    return new Promise((resolve) => { landPrefs = (saved) => resolve(Response.json({ [ACCOUNT_PREF_KEYS.selectedBot]: saved })); });
  }
  return Promise.resolve(Response.json({ ok: true }));
}) as typeof fetch;

let prefsMod: typeof import("@/lib/preferences");
let useToolsContext: typeof import("./useToolsContext").useToolsContext;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  prefsMod = await import("@/lib/preferences");
  ({ useToolsContext } = await import("./useToolsContext"));
  ({ createRoot } = await import("react-dom/client"));
});

for (const local of ["linked", "saved"]) {
  test(`a link's bot stays when the saved bot loads later (browser last had ${local})`, { timeout: 5000 }, async () => {
    useAppStore.setState({ selectedBot: local });
    function Sync() {
      const prefs = prefsMod.usePreferences();
      const saved = prefs.get(ACCOUNT_PREF_KEYS.selectedBot, "");
      React.useEffect(() => { if (!prefs.loading) useAppStore.getState().setSelectedBot(saved); }, [prefs.loading, saved]);
      return null;
    }
    function Page() { useToolsContext(); return null; }
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    client.setQueryData(["bots"], [{ slug: "linked", name: "Linked" }, { slug: "saved", name: "Saved" }]);
    const root = createRoot(win.document.createElement("div") as unknown as Element);
    await act(async () => root.render(
      <QueryClientProvider client={client}><MemoryRouter initialEntries={["/chat/history?bot=linked"]}>
        <prefsMod.PreferencesProvider><Sync /><Page /></prefsMod.PreferencesProvider>
      </MemoryRouter></QueryClientProvider>,
    ));
    await act(async () => { landPrefs("saved"); await new Promise((r) => setTimeout(r, 20)); });
    const shown = useAppStore.getState().selectedBot;
    await act(async () => root.unmount());
    client.clear();
    assert.equal(shown, "linked");
  });
}
