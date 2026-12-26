// TASK-3921: the bell unmounts on pages without bot controls (Home). Its feed
// must keep taking notification_changed frames while it is away and after it
// comes back, without re-reading the feed.
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";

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
  const state = { unread: 6, asOf: 1_000, reads: 0 };
  t.mock.method(globalThis, "fetch", async (url: unknown, init?: RequestInit) => {
    if (String(url).startsWith("/api/notifications?")) {
      state.reads += 1;
      return Response.json({ items: [], unreadByBot: counts(state.unread), asOf: state.asOf });
    }
    if (String(url) === "/api/notifications/mark-read") {
      assert.deepEqual(JSON.parse(String(init?.body)).all, true);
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
  const client = new QueryClient();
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
