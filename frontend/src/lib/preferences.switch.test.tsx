import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { create } from "zustand";
import { ACCOUNT_PREF_KEYS } from "./prefKeys";

// Mount the real PreferencesProvider across user switches; only the network
// and the app store (a real zustand store with just selectedUser) are stand-ins.
const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  CustomEvent: { configurable: true, value: win.CustomEvent },
});
const useAppStore = create<{ selectedUser: string }>(() => ({ selectedUser: "a" }));
mock.module("@/lib/useAppStore", { namedExports: { useAppStore } });

type Pending = { subject: string; method: string; body?: string; keepalive?: boolean; order?: string; resolve: (data: unknown, status?: number) => void };
const requests: Pending[] = [];
globalThis.fetch = ((_url: string, init?: RequestInit) => new Promise((resolveFetch) => {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  requests.push({
    subject: headers["X-BawtHub-Subject"], method: init?.method ?? "GET", body: init?.body as string | undefined,
    keepalive: init?.keepalive, order: headers["X-BawtHub-Preference-Order"], resolve: (data, status = 200) => resolveFetch(new Response(JSON.stringify(data), { status })),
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

const leavePage = () => act(() => { win.dispatchEvent(new win.Event("pagehide")); });
const loaded = async () => {
  requests.length = 0; useAppStore.setState({ selectedUser: "a" });
  const view = mount();
  take("GET", "a").resolve({}); await settle();
  return view;
};

test("a change made just before the page closes is sent at once and outlives the page", { timeout: 5000 }, async () => {
  const { seen, root } = await loaded();
  act(() => seen.api!.set("voice", "new"));
  assert.equal(requests.length, 0);
  leavePage();
  const put = take("PUT", "a");
  assert.deepEqual(JSON.parse(put.body!), { voice: "new" });
  assert.equal(put.keepalive, true);
  put.resolve({ ok: true });
  await pastFlush();
  assert.equal(requests.length, 0, "the cancelled timer does not send it twice");
  act(() => root.unmount());
});

test("closing the page sends a change waiting behind an unfinished save", { timeout: 5000 }, async () => {
  const { seen, root } = await loaded();
  act(() => seen.api!.set("voice", "first"));
  await pastFlush();
  const first = take("PUT", "a"); // held
  act(() => seen.api!.set("new-choice", "second"));
  leavePage();
  const second = take("PUT", "a");
  assert.deepEqual(JSON.parse(second.body!), { "new-choice": "second" });
  first.resolve({ ok: true }); second.resolve({ ok: true }); await settle();
  act(() => root.unmount());
});

test("a save sent on closing is stamped later than the unfinished save of the same setting", { timeout: 5000 }, async () => {
  const { seen, root } = await loaded();
  act(() => { seen.api!.set("voice", "A"); seen.api!.set("new-choice", "x"); });
  await pastFlush();
  const first = take("PUT", "a"); // held
  act(() => seen.api!.set("voice", "B"));
  act(() => seen.api!.set("new-choice", null));
  leavePage();
  const second = take("PUT", "a");
  assert.equal(JSON.parse(second.body!).voice, "B");
  const [[page, a], [samePage, b]] = [first.order!.split(":"), second.order!.split(":")];
  assert.equal(page, samePage);
  assert.ok(Number(b) > Number(a));
  second.resolve({ ok: true }); first.resolve({ ok: true }); await settle();
  assert.equal(seen.voice, "B");
  act(() => root.unmount());
});

test("a failed save is retried without resending the ones that worked", { timeout: 5000 }, async () => {
  const { seen, root } = await loaded();
  act(() => seen.api!.set("voice", "kept"));
  await pastFlush();
  const held = take("PUT", "a");
  act(() => { seen.api!.set("new-choice", "x"); seen.api!.remove("old-choice"); });
  held.resolve({ ok: true }); await settle();
  take("PUT", "a").resolve({ ok: true });
  take("DELETE", "a").resolve({ error: "busy" }, 503);
  await settle();
  await act(async () => { await new Promise((r) => setTimeout(r, 1100)); });
  assert.deepEqual(requests.map((r) => r.method), ["DELETE"]);
  take("DELETE", "a").resolve({ ok: true }); await settle();
  act(() => root.unmount());
});

test("a save too large to outlive the page is still sent normally", { timeout: 5000 }, async () => {
  const { seen, root } = await loaded();
  act(() => seen.api!.set("voice", "x".repeat(70_000)));
  leavePage();
  const put = take("PUT", "a");
  assert.equal(put.keepalive, false);
  put.resolve({ ok: true }); await settle();
  act(() => root.unmount());
});

test("a refused entry goes back to the last saved value, and only its newest write decides", { timeout: 5000 }, async () => {
  const { seen, root } = await loaded();
  const entry = () => (seen.voice as Record<string, unknown> | null)?.a ?? null;
  act(() => seen.api!.setEntry("voice", "a", 1));
  await settle();
  take("PATCH", "a").resolve({ value: { a: 1 } }); await settle();
  assert.equal(entry(), 1);

  act(() => seen.api!.setEntry("voice", "a", 2));
  act(() => seen.api!.setEntry("voice", "a", 3));
  await settle();
  take("PATCH", "a").resolve({}, 400); await settle();
  assert.equal(entry(), 3, "the newer write is still on its way");
  take("PATCH", "a").resolve({}, 400); await settle();
  assert.equal(entry(), 1);
  act(() => root.unmount());
});

test("an edit not saved yet when its bot is renamed is saved under the new ID, even one already on its way (TASK-4564)", { timeout: 5000 }, async () => {
  const { emitAppEvent } = await import("@/lib/appEvents");
  const { seen, root } = await loaded();
  const rename = () => act(() => { emitAppEvent("app:bot-profile-changed", { bot_id: "new-bot", renamed_from: "old-bot" }); });
  const speeds = () => seen.api!.get(ACCOUNT_PREF_KEYS.voiceSpeeds, null);
  const saved = (request: Pending) => (JSON.parse(request.body!) as Record<string, unknown>)[ACCOUNT_PREF_KEYS.voiceSpeeds];

  act(() => seen.api!.set(ACCOUNT_PREF_KEYS.voiceSpeeds, { "old-bot": 1.5 }));
  rename();
  assert.deepEqual(speeds(), { "new-bot": 1.5 });
  await pastFlush();
  const queued = take("PUT", "a");
  assert.deepEqual(saved(queued), { "new-bot": 1.5 });
  queued.resolve({ ok: true }); await settle();

  act(() => seen.api!.set(ACCOUNT_PREF_KEYS.voiceSpeeds, { "old-bot": 2 }));
  await pastFlush();
  const onItsWay = take("PUT", "a");
  rename();
  onItsWay.resolve({ ok: true }); await pastFlush();
  const again = take("PUT", "a");
  assert.deepEqual(saved(again), { "new-bot": 2 });
  again.resolve({ ok: true }); await settle();
  assert.deepEqual(speeds(), { "new-bot": 2 });
  act(() => root.unmount());
});

test("one entry changed while its bot is renamed is saved under the new ID, queued or on its way (TASK-4564)", { timeout: 5000 }, async () => {
  const { emitAppEvent } = await import("@/lib/appEvents");
  const { seen, root } = await loaded();
  const key = ACCOUNT_PREF_KEYS.voiceSpeeds;
  const sent = () => { const r = take("PATCH", "a"); const { entry, value } = JSON.parse(r.body!); return { r, entry, value }; };
  act(() => { seen.api!.setEntry(key, "old-bot", 1.5); seen.api!.setEntry(key, "old-bot", 2); });
  await settle();
  const onItsWay = sent();
  assert.deepEqual([onItsWay.entry, onItsWay.value], ["old-bot", 1.5]);
  act(() => { emitAppEvent("app:bot-profile-changed", { bot_id: "new-bot", renamed_from: "old-bot" }); });
  assert.deepEqual(seen.api!.get(key, null), { "new-bot": 2 });

  // It landed under the old ID after the server's move: taken back, then saved again.
  onItsWay.r.resolve({ value: { "old-bot": 1.5 } }); await settle();
  const takenBack = sent();
  assert.deepEqual([takenBack.entry, takenBack.value], ["old-bot", null]);
  takenBack.r.resolve({ value: {} }); await settle();
  const again = sent();
  assert.deepEqual([again.entry, again.value], ["new-bot", 1.5]);
  again.r.resolve({ value: { "new-bot": 1.5 } }); await settle();

  // The one queued behind it never uses the old ID; refused, it goes back under the new one.
  const queued = sent();
  assert.deepEqual([queued.entry, queued.value], ["new-bot", 2]);
  queued.r.resolve({}, 400); await settle();
  assert.deepEqual(seen.api!.get(key, null), { "new-bot": 1.5 });
  assert.equal(requests.length, 0);
  act(() => root.unmount());
});

test("a page starts from the settings last seen here, still loading, and the server's answer replaces them (TASK-4753)", { timeout: 5000 }, async () => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: win.localStorage });
  try {
    requests.length = 0; useAppStore.setState({ selectedUser: "a" });
    const first = mount();
    assert.equal(first.seen.voice, null);
    take("GET", "a").resolve({ voice: "saved" }); await settle(); await pastFlush();
    act(() => first.root.unmount());

    const again = mount();
    assert.equal(again.seen.voice, "saved"); assert.equal(again.seen.loading, true);
    take("GET", "a").resolve({ voice: "changed elsewhere" }); await settle();
    assert.equal(again.seen.voice, "changed elsewhere"); assert.equal(again.seen.loading, false);
    assert.equal(requests.length, 0, "what was remembered is never written back");
    act(() => again.root.unmount());
  } finally {
    win.localStorage.clear();
    if (storage) Object.defineProperty(globalThis, "localStorage", storage); else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
