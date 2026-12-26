import assert from "node:assert/strict";
import test, { after, afterEach, before, beforeEach, mock } from "node:test";
import { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { RELAY_QUIET_MS, useNotificationStore as store, type NotifyOptions } from "@/lib/notifications/useNotificationStore";

const window = new Window({ url: "http://localhost/chat", width: 390, height: 800 });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  Event: { configurable: true, value: window.Event },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  ResizeObserver: { configurable: true, value: class { observe() {} disconnect() {} } },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// The test page has no layout: a phone-width row that fits two 160px pills.
Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 375 });
window.HTMLElement.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, 160, 44);

let root: import("react-dom/client").Root;
let Ticker: typeof import("./NotificationTicker").default;
const client = new QueryClient();

function Row() {
  const { notifications, dismiss, dismissRelays } = store();
  return <Ticker notifications={notifications} onOpen={() => {}} onDismiss={dismiss} onDismissRelays={dismissRelays} />;
}

before(async () => {
  const { createRoot } = await import("react-dom/client");
  Ticker = (await import("./NotificationTicker")).default;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
after(() => { act(() => root.unmount()); client.clear(); window.close(); });
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  store.setState({ notifications: [], history: [], relayQuietUntil: 0 });
  act(() => root.render(<MemoryRouter><QueryClientProvider client={client}><Row /></QueryClientProvider></MemoryRouter>));
});
afterEach(() => mock.timers.reset());

const relay = (id: string, opts: NotifyOptions = {}) => act(() => {
  store.getState().notify(`message ${id}`, {
    dedupeKey: id, replace: true, durationMs: 60_000, relay: { from: "one", to: "two", phase: "working" }, ...opts,
  });
});
const live = () => store.getState().notifications.map((n) => n.message);

function swipeUp(pill: Element) {
  const send = (type: string, y: number) => act(() => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { pointerId: 1, pointerType: "touch", isPrimary: true, clientX: 100, clientY: y });
    pill.dispatchEvent(event as unknown as Event);
  });
  send("pointerdown", 80);
  send("pointermove", 50);
  send("pointerup", 20);
}

test("swiping one bot pill up clears every bot pill, folded ones too, and leaves other notices", () => {
  for (const id of ["a", "b", "c"]) relay(id);
  act(() => { store.getState().notify("Disk is nearly full", { tone: "warning" }); });
  relay("d");
  const pills = document.querySelectorAll(".relay-toast");
  assert.ok(pills.length > 0 && pills.length < 4, "some bot pills are folded");
  swipeUp(pills[pills.length - 1]);
  assert.deepEqual(live(), ["Disk is nearly full"]);
  assert.equal(document.querySelectorAll(".relay-toast").length, 0);
});

test("after the swipe new bot pills stay off the bar for five seconds but reach the event log", () => {
  relay("a");
  swipeUp(document.querySelector(".relay-toast")!);
  relay("b");
  relay("a");
  assert.deepEqual(live(), []);
  assert.equal(store.getState().history.filter((event) => event.dedupeKey === "b").length, 1);
  mock.timers.tick(RELAY_QUIET_MS);
  relay("c");
  assert.deepEqual(live(), ["message c"]);
});

test("a warning, an error and a failed bot message still show during those five seconds", () => {
  act(() => store.getState().dismissRelays());
  act(() => { store.getState().notify("Careful", { tone: "warning" }); store.getState().notify("Broken", { tone: "error" }); });
  relay("failed", { tone: "error", relay: { from: "one", to: "two", phase: "failed" } });
  assert.deepEqual(live(), ["Careful", "Broken", "message failed"]);
});

test("the X dismisses only its own pill", () => {
  relay("a");
  relay("b");
  act(() => { document.querySelector<HTMLElement>(".relay-toast .relay-dismiss")!.click(); });
  assert.equal(live().length, 1);
  relay("c");
  assert.equal(live().length, 2);
});

test("an upward swipe is claimed from the browser, so the next tap reaches the menu; sideways is not", () => {
  const claimed = (dx: number, dy: number) => {
    relay("a");
    const pill = document.querySelector(".relay-toast")!;
    const send = (type: string, x: number, y: number) => act(() => {
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { pointerId: 1, pointerType: "touch", isPrimary: true, clientX: x, clientY: y });
      pill.dispatchEvent(event as unknown as Event);
    });
    send("pointerdown", 100, 80);
    send("pointermove", 100 + dx, 80 + dy);
    const move = new window.Event("touchmove", { bubbles: true, cancelable: true });
    pill.dispatchEvent(move as unknown as Event);
    send("pointercancel", 100, 80);
    return move.defaultPrevented;
  };
  assert.equal(claimed(0, -30), true);
  assert.equal(claimed(30, 0), false);
  assert.equal(claimed(0, -3), false, "a tap is left alone");
});
