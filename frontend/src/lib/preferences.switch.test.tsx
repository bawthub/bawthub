import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { create } from "zustand";

// Mount the real PreferencesProvider across user switches; only the network
// and the app store (a real zustand store with just selectedUser) are stand-ins.
const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const useAppStore = create<{ selectedUser: string }>(() => ({ selectedUser: "a" }));
mock.module("@/app/useAppStore", { namedExports: { useAppStore } });

type Pending = { subject: string; method: string; body?: string; resolve: (data: unknown) => void };
const requests: Pending[] = [];
globalThis.fetch = ((_url: string, init?: RequestInit) => new Promise((resolveFetch) => {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  requests.push({
    subject: headers["X-BawtHub-Subject"], method: init?.method ?? "GET", body: init?.body as string | undefined,
    resolve: (data) => resolveFetch(new Response(JSON.stringify(data), { status: 200 })),
  });
})) as typeof fetch;
const take = (method: string, subject: string) => {
  const i = requests.findIndex((r) => r.method === method && r.subject === subject);
  assert.ok(i >= 0, `expected ${method} for ${subject}; have ${requests.map((r) => `${r.method}:${r.subject}`).join(",")}`);
  return requests.splice(i, 1)[0];
};

let mod: typeof import("./preferences"), createRoot: typeof import("react-dom/client").createRoot;
before(async () => { mod = await import("./preferences"); ({ createRoot } = await import("react-dom/client")); });

function mount() {
  const seen: { voice: unknown; other: unknown; loading: boolean; api?: ReturnType<typeof mod.usePreferences> } = { voice: null, other: null, loading: true };
  function Probe() {
    const prefs = mod.usePreferences();
    seen.voice = prefs.get("voice", null); seen.other = prefs.get("new-choice", null); seen.loading = prefs.loading; seen.api = prefs;
    return null;
  }
  const root = createRoot(win.document.createElement("div") as unknown as Element);
  act(() => root.render(<mod.PreferencesProvider><Probe /></mod.PreferencesProvider>));
  return { seen, root };
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const pastFlush = () => act(async () => { await new Promise((r) => setTimeout(r, 350)); });

test("an unsettled edit for the previous user never reappears after a switch", { timeout: 5000 }, async () => {
  requests.length = 0; useAppStore.setState({ selectedUser: "a" });
  const { seen, root } = mount();
  take("GET", "a").resolve({}); await settle();
  act(() => seen.api!.set("voice", "A-voice"));
  assert.equal(seen.voice, "A-voice");
  act(() => useAppStore.setState({ selectedUser: "b" }));
  assert.equal(seen.voice, null); assert.equal(seen.loading, true);
  take("GET", "b").resolve({}); await settle();
  assert.equal(seen.voice, null); assert.equal(seen.loading, false);
  // A resync refresh (wake/reconnect) while A's write is still unsettled must not replay it into B.
  act(() => { win.dispatchEvent(new win.CustomEvent("app:resync", { detail: { reason: "wake", gapMs: 0 } })); });
  take("GET", "b").resolve({}); await settle();
  assert.equal(seen.voice, null);
  // A's write still goes to A, not to whoever is selected now.
  await pastFlush();
  const put = take("PUT", "a");
  assert.deepEqual(JSON.parse(put.body!), { voice: "A-voice" });
  put.resolve({ ok: true }); await settle();
  act(() => root.unmount());
});

test("an edit made while the new user's snapshot is loading survives that snapshot", { timeout: 5000 }, async () => {
  requests.length = 0; useAppStore.setState({ selectedUser: "b" });
  const { seen, root } = mount();
  take("GET", "b").resolve({}); await settle();
  act(() => useAppStore.setState({ selectedUser: "c" }));
  act(() => seen.api!.set("new-choice", "C-value"));
  take("GET", "c").resolve({}); await settle();
  assert.equal(seen.other, "C-value"); assert.equal(seen.loading, false);
  await pastFlush();
  take("PUT", "c").resolve({ ok: true }); await settle();
  act(() => root.unmount());
});

test("switching back to a user never keeps the other user's value for a key that settled meanwhile", { timeout: 5000 }, async () => {
  requests.length = 0; useAppStore.setState({ selectedUser: "c" });
  const { seen, root } = mount();
  take("GET", "c").resolve({}); await settle();
  act(() => seen.api!.set("voice", "C-voice"));
  await pastFlush();
  const put = take("PUT", "c"); // held
  act(() => useAppStore.setState({ selectedUser: "a" }));
  take("GET", "a").resolve({ voice: "A-voice" }); await settle();
  assert.equal(seen.voice, "A-voice");
  act(() => useAppStore.setState({ selectedUser: "c" }));
  const get = take("GET", "c"); // held
  put.resolve({ ok: true }); await settle();
  get.resolve({ voice: "C-voice" }); await settle();
  assert.equal(seen.voice, "C-voice"); assert.equal(seen.loading, false);
  act(() => root.unmount());
});
