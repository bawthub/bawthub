// TASK-3921: the bell unmounts on pages without bot controls (Home). Its feed
// must keep taking notification_changed frames while it is away and after it
// comes back, without re-reading the feed.
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { isFailureShownByCaller } from "@/lib/backgroundRequest";

const window = new Window({ url: "http://localhost/tasks" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  Event: { configurable: true, value: window.Event },
  requestAnimationFrame: { configurable: true, value: () => 0 },
  cancelAnimationFrame: { configurable: true, value: () => undefined },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("@/lib/routing", { namedExports: { usePathname: () => "/tasks", useRouter: () => ({ push() {} }) } });
const health: unknown[] = [];
mock.module("@/app/system/useSystemHealth", { namedExports: { useSystemHealth: () => ({ alerts: health, view: { status: "ok" }, isSuccess: true }) } });
for (const path of ["./notifications/OpsJobHistorySection", "./notifications/DevicePushControl",
  "./notifications/PendingApprovalsSection", "./notifications/ApprovalHistoryContent"]) {
  mock.module(path, { defaultExport: () => null });
}
mock.module("./useSetSelectedBot", { namedExports: { useSetSelectedBot: () => () => {} } });
mock.module("./notifications/useCrossBotApprovalsHydration", { namedExports: { useCrossBotApprovalsHydration: () => {} } });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [] }), isAgentBot: () => false } });

const counts = (n: number) => ({ "bot-a": { INFO: n, WARNING: 0, CRITICAL: 0 } });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

async function mount(t: { mock: typeof mock }) {
  const state = { unread: 6, asOf: 1_000, reads: 0, marks: [] as boolean[], down: false, held: undefined as Promise<void> | undefined };
  t.mock.method(globalThis, "fetch", async (url: unknown, init?: RequestInit) => {
    if (String(url).startsWith("/api/notifications?")) {
      state.reads += 1;
      state.marks.push(isFailureShownByCaller(String(url), init));
      await state.held;
      if (state.down) return Response.json({ detail: "The database is busy" }, { status: 500 });
      return Response.json({ items: [], unreadByBot: counts(state.unread), asOf: state.asOf });
    }
    if (String(url) === "/api/notifications/mark-read") {
      assert.deepEqual(JSON.parse(String(init?.body)).all, true);
      assert.equal(isFailureShownByCaller(String(url), init), true);
      frame(5_000, 0);
      return Response.json({ ok: true });
    }
    return Response.json({ batches: [] });
  });
  const { useAppStore } = await import("@/lib/useAppStore");
  useAppStore.setState({ selectedUser: "user-a" });
  const { default: Bell } = await import("./NotificationCenterControl");
  const { default: Sync } = await import("./notifications/PendingApprovalsSync");
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const show = async (bell: boolean) => {
    await act(async () => root.render(<QueryClientProvider client={client}><Sync />{bell ? <Bell /> : null}</QueryClientProvider>));
    await settle();
  };
  const badge = () => host.querySelector("button span")?.textContent ?? "";
  return { state, show, badge, host, end: async () => { await act(async () => root.unmount()); client.clear(); host.remove(); } };
}
function frame(at: number, unread: number) {
  globalThis.window.dispatchEvent(new CustomEvent("app:notification-changed", { detail: {
    _type: "notification_changed", user_id: "user-a", at, items: [], read: null, unread_by_bot: counts(unread),
  } }));
}
const push = async (at: number, unread: number) => { await act(async () => frame(at, unread)); await settle(); };

test("rows keep their place while the panel is open, and a dismissed alert goes at once", async (t) => {
  const bell = await mount(t);
  const alert = (key: string) => ({ key, label: `Alert ${key}`, severity: "WARNING", reason: "down", startedAt: null });
  const row = (id: string, minute: number) => ({
    id, botId: "bot-a", turnId: `turn-${id}`, title: `Row ${id}`, body: "done", severity: "INFO", metadata: null, readAt: null,
    createdAt: `2030-01-01T00:0${minute}:00.000Z`,
  });
  const arrives = (at: number, items: unknown[]) => act(async () => {
    window.dispatchEvent(new window.CustomEvent("app:notification-changed", { detail: {
      _type: "notification_changed", user_id: "user-a", at, items, read: null, unread_by_bot: counts(items.length),
    } }) as never);
  });
  const listed = () => (document.body.textContent ?? "").match(/Alert (one|two|three)|Row [ab]/g) ?? [];
  const toggle = () => act(async () => bell.host.querySelector("button")!.click());
  try {
    health.push(alert("one"), alert("two"));
    await bell.show(true);
    await arrives(2_000, [row("a", 1)]);
    await toggle();
    assert.deepEqual(listed(), ["Alert one", "Alert two", "Row a"]);

    health.splice(0, 1);
    health.push(alert("three"));
    await arrives(3_000, [row("b", 2)]);
    assert.deepEqual(listed(), ["Alert one", "Alert two", "Row a"]);

    await act(async () => (document.querySelector('[aria-label="Dismiss Alert one"]') as HTMLElement).click());
    assert.deepEqual(listed(), ["Alert two", "Row a"]);

    await toggle();
    await toggle();
    assert.deepEqual(listed(), ["Alert two", "Alert three", "Row b", "Row a"]);
  } finally { health.length = 0; await bell.end(); }
});

test("a remounted bell clears on Mark all and still shows what comes next, without another read", async (t) => {
  const bell = await mount(t);
  try {
    await bell.show(true);
    assert.equal(bell.badge(), "6");
    await bell.show(false);
    await bell.show(true);
    assert.equal(bell.badge(), "6");
    await act(async () => bell.host.querySelector("button")!.click());
    const markAll = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("Mark all"))!;
    await act(async () => markAll.click());
    await settle();
    assert.equal(bell.badge(), "");
    await push(6_000, 2);
    assert.equal(bell.badge(), "2");
    assert.equal(bell.state.reads, 1);
  } finally { await bell.end(); }
});

test("a frame that lands while the bell is away is there when it returns", async (t) => {
  const bell = await mount(t);
  try {
    await bell.show(true);
    await bell.show(false);
    await push(2_000, 0);
    await bell.show(true);
    assert.equal(bell.badge(), "");
    assert.equal(bell.state.reads, 1);
  } finally { await bell.end(); }
});

test("a resync while the bell is away makes it read again, even if a frame follows", async (t) => {
  const bell = await mount(t);
  try {
    await bell.show(true);
    await bell.show(false);
    // The stream dropped: rows changed that no frame told us about.
    Object.assign(bell.state, { unread: 3, asOf: 4_000 });
    await act(async () => { globalThis.window.dispatchEvent(new CustomEvent("app:resync", { detail: { reason: "wake", gapMs: 0 } })); });
    await push(3_500, 9);
    await bell.show(true);
    assert.equal(bell.badge(), "3");
    assert.equal(bell.state.reads, 2);
  } finally { await bell.end(); }
});

test("Escape closes the open panel and returns focus to the bell", async (t) => {
  const bell = await mount(t);
  const markAll = () => Array.from(document.querySelectorAll("button")).some((b) => b.textContent?.includes("Mark all"));
  try {
    await bell.show(true);
    const button = bell.host.querySelector("button")!;
    await act(async () => button.click());
    assert.equal(markAll(), true);
    await act(async () => { window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
    assert.equal(markAll(), false);
    assert.ok(document.activeElement === button);
  } finally { await bell.end(); }
});

test("a feed still loading says so beside an alert, which alone would read as the whole list", async (t) => {
  const bell = await mount(t);
  let release = () => {};
  bell.state.held = new Promise((resolve) => { release = resolve; });
  health.push({ key: "disk", label: "Disk is nearly full", severity: "WARNING", reason: "92% used", startedAt: null });
  const said = () => document.body.textContent ?? "";
  try {
    await bell.show(true);
    await act(async () => bell.host.querySelector("button")!.click());
    assert.match(said(), /Disk is nearly full.*Loading notifications…/);
    release();
    await settle();
    assert.match(said(), /Disk is nearly full/);
    assert.doesNotMatch(said(), /Loading notifications…/);
  } finally { health.length = 0; await bell.end(); }
});

test("a feed that didn't load says why in the panel and Retry reads it again", async (t) => {
  const bell = await mount(t);
  bell.state.down = true;
  const said = () => document.body.textContent ?? "";
  try {
    await bell.show(true);
    await act(async () => bell.host.querySelector("button")!.click());
    assert.match(said(), /Notifications couldn't be loaded.*The database is busy/);
    assert.doesNotMatch(said(), /No notifications yet/);
    bell.state.down = false;
    await act(async () => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Retry")!.click());
    await settle();
    assert.doesNotMatch(said(), /couldn't be loaded/);
    assert.match(said(), /No notifications yet/);
    assert.equal(bell.badge(), "6");
  } finally { await bell.end(); }
});

test("a Retry that fails too says so once: in the open panel, or as a notice if the bell was closed", async (t) => {
  const { useNotificationStore } = await import("@/lib/notifications/useNotificationStore");
  const notices = () => useNotificationStore.getState().notifications.map((n) => n.title);
  useNotificationStore.getState().clear();
  const bell = await mount(t);
  bell.state.down = true;
  const said = () => document.body.textContent ?? "";
  const toggle = () => act(async () => bell.host.querySelector("button")!.click());
  const retry = () => act(async () => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Retry")!.click());
  try {
    await bell.show(true);
    await toggle();
    await retry();
    await settle();
    assert.match(said(), /Notifications couldn't be loaded.*The database is busy/);
    assert.deepEqual(notices(), []);

    let release = () => {};
    bell.state.held = new Promise((resolve) => { release = resolve; });
    await retry();
    await toggle();
    release();
    await settle();
    assert.deepEqual(notices(), ["Notifications couldn't be loaded"]);

    // A read nobody pressed Retry for still reports itself.
    await act(async () => { globalThis.window.dispatchEvent(new CustomEvent("app:resync", { detail: { reason: "wake", gapMs: 0 } })); });
    await settle();
    assert.deepEqual(bell.state.marks, [false, true, true, false]);
  } finally { useNotificationStore.getState().clear(); await bell.end(); }
});
