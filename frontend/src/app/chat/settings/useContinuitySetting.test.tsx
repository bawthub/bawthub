import assert from "node:assert/strict";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const writes: Array<[string, unknown]> = [];
mock.module("@/app/tools/api", {
  namedExports: {
    toolsApi: {
      // Never resolves: the settings query stays loading (cold cache).
      getRuntimeSettings: () => new Promise(() => {}),
      setRuntimeSetting: async (_scope: string, key: string, value: unknown) => { if (refuse) throw new Error("settings unavailable"); writes.push([key, value]); },
    },
  },
});

let refuse = false;
let useContinuitySetting: typeof import("./useContinuitySetting").useContinuitySetting;

before(async () => {
  ({ useContinuitySetting } = await import("./useContinuitySetting"));
});

function mount(qc: QueryClient) {
  let hook!: ReturnType<typeof useContinuitySetting>;
  function Probe() { hook = useContinuitySetting("snark"); return null; }
  const root = createRoot(document.createElement("div") as unknown as Element);
  act(() => root.render(<QueryClientProvider client={qc}><Probe /></QueryClientProvider>));
  return { get: () => hook, unmount: () => act(() => root.unmount()) };
}

test("TASK-851: toggles are inert until the bot's settings load", async () => {
  writes.length = 0;
  const qc = new QueryClient();
  const view = mount(qc);
  assert.equal(view.get().isLoading, true);
  await act(async () => { view.get().setHistory(true); view.get().setSummaries(true); });
  assert.deepEqual(writes, [], "a cold-cache click must not write a guessed scope");
  view.unmount();
  qc.clear();
});

test("TASK-851: once loaded, a toggle preserves the other bit", async () => {
  writes.length = 0;
  const qc = new QueryClient();
  qc.setQueryData(["runtime-settings", "bot", "snark"], { settings: [{ key: "history_scope", value: "summaries" }] });
  const view = mount(qc);
  await act(async () => { view.get().setHistory(true); await view.get().flushWrite(); });
  assert.deepEqual(writes, [["history_scope", "inline+summaries"], ["session_memory_continuity", true]]);
  view.unmount();
  qc.clear();
});

test("toggleHistoryShortcut is inert until the bot's settings load", async () => {
  writes.length = 0;
  const qc = new QueryClient();
  const view = mount(qc);
  await act(async () => { view.get().toggleHistoryShortcut(); });
  assert.deepEqual(writes, [], "a cold-cache shortcut must not overwrite the other scope bit");
  view.unmount();
  qc.clear();
});

test("a refused change is reported and stops the /new waiting on it", async () => {
  writes.length = 0;
  refuse = true;
  const qc = new QueryClient();
  qc.setQueryData(["runtime-settings", "bot", "snark"], { settings: [{ key: "history_scope", value: "none" }] });
  const view = mount(qc);
  await act(async () => {
    view.get().setHistory(true);
    await assert.rejects(view.get().flushWrite(), /settings unavailable/);
  });
  assert.equal(useNotificationStore.getState().notifications[0]?.message, "settings unavailable");
  await view.get().flushWrite();
  refuse = false;
  view.unmount();
  qc.clear();
});
