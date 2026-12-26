import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { create } from "zustand";
import { timelineRangePrefKey } from "@/lib/prefKeys";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, localStorage: { configurable: true, value: win.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const useAppStore = create<{ selectedUser: string }>(() => ({ selectedUser: "hint" }));
mock.module("@/lib/useAppStore", { namedExports: { useAppStore } });
type Request = {
  url: string; method: string; body?: string; signal?: AbortSignal;
  resolve: (data: unknown, owner?: string, status?: number) => void;
};
const requests: Request[] = [];
globalThis.fetch = ((url: string, init?: RequestInit) => new Promise((resolve, reject) => {
  init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
  requests.push({
    url, method: init?.method ?? "GET", body: init?.body as string | undefined, signal: init?.signal ?? undefined,
    resolve: (data, owner = "account-a", status = 200) => resolve(new Response(JSON.stringify(data), {
      status, headers: { "X-BawtHub-Preference-Owner": owner },
    })),
  });
})) as typeof fetch;
function take(method: string) {
  const i = requests.findIndex((r) => r.method === method);
  assert.ok(i >= 0, `Expected ${method}; have ${requests.map((r) => r.method)}`);
  return requests.splice(i, 1)[0];
}
let prefs: typeof import("@/lib/preferences");
let ranges: typeof import("./useTimelineRangePreference");
let store: typeof import("../useChatUiStore");
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  prefs = await import("@/lib/preferences");
  ranges = await import("./useTimelineRangePreference");
  store = await import("../useChatUiStore");
  ({ createRoot } = await import("react-dom/client"));
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const pastFlush = () => act(async () => { await new Promise((r) => setTimeout(r, 350)); });
function mount(bot = "bot-a", copies = 1) {
  localStorage.clear(); requests.length = 0;
  useAppStore.setState({ selectedUser: "hint" });
  const seen: { value?: ReturnType<typeof ranges.useTimelineRangePreference> } = {};
  function Probe() { seen.value = ranges.useTimelineRangePreference(bot); return null; }
  const root = createRoot(win.document.createElement("div") as unknown as Element);
  act(() => root.render(<prefs.PreferencesProvider>{Array.from({ length: copies }, (_, i) => <Probe key={i} />)}</prefs.PreferencesProvider>));
  return { root, seen };
}
function legacy(bot: string, days: number) {
  const base = store.useChatUiStore.getState();
  base.setDraft(bot, `draft-${bot}`);
  store.useChatUiStore.setState((s) => ({
    byBot: { ...s.byBot, [bot]: { ...s.byBot[bot], timelineRange: { kind: "recent", days } } },
  }));
}

test("server owner claims all legacy bots before lazy import; identical panes share bootstrap/import", async () => {
  legacy("bot-a", 30); legacy("bot-b", 90);
  const { root, seen } = mount("bot-a", 2);
  assert.equal(seen.value!.ready, false);
  assert.equal(requests.length, 1);
  take("GET").resolve({});
  await settle();
  assert.equal(localStorage.getItem("bawthub-legacy-preference-owner-v1"), "account-a");
  assert.deepEqual(seen.value!.range, { kind: "recent", days: 30 });
  assert.equal(requests.length, 1);
  const migration = take("POST");
  assert.equal(JSON.parse(migration.body!).owner, "account-a"); // not selected-user hint
  assert.ok(store.useChatUiStore.getState().byBot["bot-a"].timelineRange);
  migration.resolve({ value: { kind: "recent", days: 7 } }); // newer choice from another origin
  await settle();
  assert.deepEqual(seen.value!.range, { kind: "recent", days: 7 });
  assert.equal(store.useChatUiStore.getState().byBot["bot-a"].timelineRange, undefined);
  assert.deepEqual(store.useChatUiStore.getState().byBot["bot-b"].timelineRange, { kind: "recent", days: 90 });
  assert.equal(store.useChatUiStore.getState().byBot["bot-a"].draft, "draft-bot-a");
  act(() => root.unmount());
});

test("a local choice racing legacy import wins, persists only through the shared preference API", async () => {
  legacy("bot-a", 30);
  const { root, seen } = mount();
  take("GET").resolve({}); await settle();
  const migration = take("POST");
  act(() => seen.value!.setRange({ kind: "recent", days: 90 }));
  migration.resolve({ value: { kind: "recent", days: 30 } }); await settle();
  assert.deepEqual(seen.value!.range, { kind: "recent", days: 90 });
  await pastFlush();
  const write = take("PUT");
  assert.deepEqual(JSON.parse(write.body!), { [timelineRangePrefKey("bot-a")]: { kind: "recent", days: 90 } });
  write.resolve({ ok: true }); await settle();
  assert.equal(store.useChatUiStore.getState().byBot["bot-a"].timelineRange, undefined);
  act(() => root.unmount());
});

test("switching accounts cannot claim another lazy bot or expose the previous account's saved range", async () => {
  legacy("bot-b", 90);
  const { root, seen } = mount("bot-b");
  take("GET").resolve({ [timelineRangePrefKey("bot-b")]: { kind: "recent", days: 30 } }); await settle();
  act(() => useAppStore.setState({ selectedUser: "different-hint" }));
  assert.deepEqual(seen.value!.range, { kind: "recent", days: 7 });
  assert.equal(seen.value!.ready, false);
  act(() => legacy("bot-b", 90));
  take("GET").resolve({}, "account-b"); await settle();
  assert.deepEqual(seen.value!.range, { kind: "recent", days: 7 });
  assert.equal(localStorage.getItem("bawthub-legacy-preference-owner-v1"), "account-a");
  assert.equal(requests.length, 0);
  assert.ok(store.useChatUiStore.getState().byBot["bot-b"].timelineRange);
  act(() => root.unmount());
});

test("failed preference load enables read-only default browsing instead of hanging the rail", async () => {
  const { root, seen } = mount();
  take("GET").resolve({ error: "offline" }, "account-a", 500); await settle();
  assert.equal(seen.value!.ready, true);
  assert.match(seen.value!.readOnlyHint!, /read-only/);
  assert.deepEqual(seen.value!.range, { kind: "recent", days: 7 });
  act(() => seen.value!.setRange({ kind: "all" }));
  assert.deepEqual(seen.value!.range, { kind: "recent", days: 7 });
  assert.equal(requests.length, 0);
  act(() => root.unmount());
});

test("a hanging bootstrap times out into read-only browsing", { timeout: 8000 }, async () => {
  const { root, seen } = mount();
  const request = take("GET");
  assert.ok(request.signal);
  // Follow the actual abort event, not a narrow wall-clock assertion.
  await act(async () => {
    await new Promise<void>((resolve) => request.signal!.addEventListener("abort", () => resolve(), { once: true }));
  });
  assert.equal(request.signal.aborted, true);
  assert.equal(seen.value!.ready, true);
  assert.match(seen.value!.readOnlyHint!, /read-only/);
  assert.equal(requests.length, 0);
  act(() => root.unmount());
});

test("invalid saved ranges read as7d without rewriting or importing over them", async () => {
  legacy("bot-a", 30);
  const { root, seen } = mount();
  take("GET").resolve({ [timelineRangePrefKey("bot-a")]: { kind: "recent", days: -1 } }); await settle();
  assert.deepEqual(seen.value!.range, { kind: "recent", days: 7 });
  assert.equal(requests.length, 0);
  act(() => root.unmount());
});

test("failed migration retains all old values; anonymous changes are memory-only", async () => {
  legacy("bot-a", 30);
  const first = mount();
  take("GET").resolve({}); await settle();
  take("POST").resolve({ error: "offline" }, "account-a", 500); await settle();
  assert.ok(store.useChatUiStore.getState().byBot["bot-a"].timelineRange);
  assert.match(first.seen.value!.migrationHint!, /could not be imported/);
  act(() => first.root.unmount());
  const second = mount();
  take("GET").resolve({}, "_anonymous"); await settle();
  act(() => second.seen.value!.setRange({ kind: "all" }));
  assert.deepEqual(second.seen.value!.range, { kind: "all" });
  assert.equal(requests.length, 0);
  assert.equal(localStorage.getItem("bawthub-legacy-preference-owner-v1"), null);
  act(() => second.root.unmount());
});
