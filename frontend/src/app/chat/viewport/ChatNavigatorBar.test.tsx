import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { ChatNavigationMode, ChatNavigatorBarProps } from "./ChatNavigatorBar";

// Layout is browser-verified on the preview; Node exercises interactions only.
const browser = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: browser },
  document: { configurable: true, value: browser.document },
  HTMLElement: { configurable: true, value: browser.HTMLElement },
  Node: { configurable: true, value: browser.Node },
  Event: { configurable: true, value: browser.Event },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

function button(host: HTMLElement, label: string) {
  const result = [...host.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === label);
  assert.ok(result, `Missing button ${label}`);
  return result;
}

const base: ChatNavigatorBarProps = {
  showLatest: true, isLocked: true, onLatest: () => {}, navigationEnabled: true,
  mode: "page", onModeChange: () => {}, canGoPrevious: true, canGoNext: true,
  onPrevious: () => {}, onNext: () => {},
};

async function mount() {
  const { default: ChatNavigatorBar } = await import("./ChatNavigatorBar");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (props: Partial<ChatNavigatorBarProps>) =>
    act(async () => root.render(<ChatNavigatorBar {...base} {...props} />));
  const cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
  return { host, render, cleanup };
}

test("steps are one tap; the step-size menu opens, selects and returns focus", async () => {
  const { host, render, cleanup } = await mount();
  const changes: ChatNavigationMode[] = [];
  let previous = 0;
  try {
    await render({ onModeChange: (mode) => changes.push(mode), onPrevious: () => { previous++; } });
    await act(async () => button(host, "Previous page").click());
    assert.equal(previous, 1);
    const trigger = button(host, "Step by page. Change step size");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.ok(host.querySelector('[role="menu"]') === null);
    await act(async () => trigger.click());
    const menu = host.querySelector('[role="menu"]');
    assert.ok(menu);
    const items = [...menu.querySelectorAll('[role="menuitemradio"]')];
    assert.deepEqual(items.map((item) => item.querySelector("span span")?.textContent), ["Pages", "Messages", "User Prompts", "Any Prompts"]);
    assert.match(items[3].textContent ?? "", /Yours, bot messages and wake-ups/);
    assert.equal(items[0].getAttribute("aria-checked"), "true");
    await act(async () => (items[1] as HTMLButtonElement).click());
    assert.deepEqual(changes, ["messages"]);
    assert.ok(host.querySelector('[role="menu"]') === null);
    assert.ok(document.activeElement === trigger);
    await act(async () => trigger.click());
    await act(async () => trigger.dispatchEvent(
      new browser.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as KeyboardEvent));
    assert.ok(host.querySelector('[role="menu"]') === null);
  } finally {
    await cleanup();
  }
});

test("Latest, retry and busy semantics while reading history", async () => {
  const { host, render, cleanup } = await mount();
  let follows = 0;
  try {
    await render({ mode: "messages", canGoNext: false, seekingDirection: "previous" });
    assert.match(host.textContent ?? "", /Reading history/);
    assert.equal(button(host, "Previous message").getAttribute("aria-busy"), "true");
    assert.equal(button(host, "Next message").disabled, true);
    await render({ mode: "messages", onLatest: () => { follows++; }, failedDirection: "previous" });
    assert.match(button(host, "Previous message").title, /retry/);
    assert.equal(button(host, "Previous message").disabled, false);
    await act(async () => button(host, "Follow latest message").click());
    assert.equal(follows, 1);
  } finally {
    await cleanup();
  }
});

test("no bar while following live; Latest alone without history to step", async () => {
  const { host, render, cleanup } = await mount();
  try {
    await render({ showLatest: false, isLocked: false });
    assert.equal(host.childElementCount, 0);
    await render({ navigationEnabled: false });
    assert.deepEqual([...host.querySelectorAll("button")].map((item) => item.getAttribute("aria-label")),
      ["Follow latest message", "Hide navigation"]);
  } finally {
    await cleanup();
  }
});

const labels = (host: HTMLElement) =>
  [...host.querySelectorAll("button")].map((item) => item.getAttribute("aria-label"));

test("X collapses to Latest + restore instead of stranding the reader", async () => {
  const { host, render, cleanup } = await mount();
  let latest = 0;
  try {
    await render({ onLatest: () => { latest++; } });
    await act(async () => button(host, "Hide navigation").click());
    assert.deepEqual(labels(host), ["Follow latest message", "Show navigation"]);
    assert.ok(host.querySelector("[data-chat-navigator][data-collapsed]"));
    await act(async () => button(host, "Follow latest message").click());
    assert.equal(latest, 1);
    await act(async () => button(host, "Show navigation").click());
    assert.ok(button(host, "Previous page"));
    assert.ok(button(host, "Hide navigation"));
  } finally {
    await cleanup();
  }
});

test("focused X and restore hand focus across; scroll reopen leaves focus alone", async () => {
  const { host, render, cleanup } = await mount();
  const scroller = document.createElement("div");
  scroller.tabIndex = 0;
  document.body.append(scroller);
  const scrollContainerRef = { current: scroller as unknown as HTMLElement };
  try {
    await render({ scrollContainerRef });
    const hide = button(host, "Hide navigation");
    hide.focus();
    await act(async () => hide.click());
    assert.ok(document.activeElement === button(host, "Show navigation"), "X hands focus to restore");
    const restore = button(host, "Show navigation");
    await act(async () => restore.click());
    assert.ok(document.activeElement === button(host, "Hide navigation"), "restore hands focus to X");
    // Pointer collapse (focus elsewhere), then a wheel reopen: focus stays put.
    scroller.focus();
    await act(async () => button(host, "Hide navigation").click());
    assert.ok(document.activeElement === scroller, "pointer collapse keeps focus");
    await act(async () => { scroller.dispatchEvent(new browser.Event("wheel", { bubbles: true }) as unknown as Event); });
    assert.ok(button(host, "Previous page"));
    assert.ok(document.activeElement === scroller, "wheel reopen keeps focus");
  } finally {
    scroller.remove();
    await cleanup();
  }
});

test("collapse survives until the reader next leaves the tail", async () => {
  const { host, render, cleanup } = await mount();
  try {
    await render({});
    await act(async () => button(host, "Hide navigation").click());
    await render({ isLocked: false });
    assert.deepEqual(labels(host), ["Follow latest message", "Show navigation"]);
    await render({ showLatest: false, isLocked: false });
    assert.equal(host.childElementCount, 0);
    await render({});
    assert.ok(button(host, "Hide navigation"));
  } finally {
    await cleanup();
  }
});

test("a deliberate scroll gesture re-expands; scroll events alone do not", async () => {
  const { host, render, cleanup } = await mount();
  const scroller = document.createElement("div");
  const item = document.createElement("button");
  const editor = document.createElement("textarea");
  scroller.append(item);
  document.body.append(scroller, editor);
  const scrollContainerRef = { current: scroller as unknown as HTMLElement };
  const collapse = () => act(async () => button(host, "Hide navigation").click());
  const fire = (target: EventTarget, event: Event) => act(async () => { target.dispatchEvent(event); });
  try {
    await render({ scrollContainerRef });
    for (const gesture of ["wheel", "touchmove"]) {
      await collapse();
      // Collapsing or streaming moves content: plain scroll events never reopen.
      await fire(scroller, new browser.Event("scroll") as unknown as Event);
      assert.ok(button(host, "Show navigation"), `still collapsed before ${gesture}`);
      await fire(scroller, new browser.Event(gesture, { bubbles: true }) as unknown as Event);
      assert.ok(button(host, "Previous page"), `${gesture} re-expands`);
    }
    await collapse();
    // Typing in an editor (or keys aimed elsewhere) does not count.
    editor.focus();
    await fire(editor, new browser.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }) as unknown as Event);
    assert.ok(button(host, "Show navigation"));
    editor.blur();
    await fire(item, new browser.KeyboardEvent("keydown", { key: "a", bubbles: true }) as unknown as Event);
    assert.ok(button(host, "Show navigation"));
    await fire(item, new browser.KeyboardEvent("keydown", { key: "PageUp", bubbles: true }) as unknown as Event);
    assert.ok(button(host, "Previous page"), "scroll key re-expands");
  } finally {
    scroller.remove(); editor.remove();
    await cleanup();
  }
});

test("down (next) sits left of up (previous), keeping each label and action", async () => {
  const { host, render, cleanup } = await mount();
  const calls: string[] = [];
  try {
    await render({ onPrevious: () => calls.push("previous"), onNext: () => calls.push("next") });
    const group = host.querySelector('[role="group"][aria-label="Chat navigation"]');
    assert.ok(group);
    const labels = [...group.querySelectorAll("button")].map((item) => item.getAttribute("aria-label"));
    assert.deepEqual(labels, ["Next page", "Step by page. Change step size", "Previous page"]);
    await act(async () => button(host, "Next page").click());
    await act(async () => button(host, "Previous page").click());
    assert.deepEqual(calls, ["next", "previous"]);
  } finally {
    await cleanup();
  }
});
