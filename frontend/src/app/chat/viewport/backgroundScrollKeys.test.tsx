import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import React, { act, useLayoutEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { backgroundScrollAction } from "./scrollInput";
import { useChatScrollLock } from "./useChatScrollLock";

// TASK-2669: the transcript is an inner scroller. When a touch tap leaves focus
// on BODY, scroll keys used to do nothing; Page Up/Down in the composer also
// left the conversation where it was.
const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, Element: { configurable: true, value: win.Element },
  HTMLElement: { configurable: true, value: win.HTMLElement }, Node: { configurable: true, value: win.Node },
  getComputedStyle: { configurable: true, value: win.getComputedStyle.bind(win) },
  requestAnimationFrame: { configurable: true, value: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: number) => clearTimeout(id) },
  ResizeObserver: { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } },
  MutationObserver: { configurable: true, value: win.MutationObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});


type Controller = ReturnType<typeof useChatScrollLock>;

function keyEvent(options: Partial<KeyboardEvent> & { key: string }) {
  return { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, repeat: false, ...options };
}

test("background keys map to transcript scroll actions; owners and modified keys are left alone", () => {
  document.body.innerHTML = '<div class="chat-transcript"><p>row</p></div><textarea data-chat-composer></textarea><button>b</button><input>';
  const transcript = document.querySelector(".chat-transcript")!;
  const composer = document.querySelector("textarea")!;
  const body = document.body;
  assert.deepEqual(backgroundScrollAction(keyEvent({ key: "PageUp" }), body, transcript), { kind: "page", direction: "previous" });
  assert.deepEqual(backgroundScrollAction(keyEvent({ key: "PageDown" }), body, transcript), { kind: "page", direction: "next" });
  assert.deepEqual(backgroundScrollAction(keyEvent({ key: " " }), body, transcript), { kind: "page", direction: "next" });
  assert.deepEqual(backgroundScrollAction(keyEvent({ key: " ", shiftKey: true }), body, transcript), { kind: "page", direction: "previous" });
  assert.deepEqual(backgroundScrollAction(keyEvent({ key: "ArrowUp" }), body, transcript), { kind: "line", direction: -1 });
  assert.deepEqual(backgroundScrollAction(keyEvent({ key: "ArrowDown" }), document.documentElement, transcript), { kind: "line", direction: 1 });
  assert.deepEqual(backgroundScrollAction(keyEvent({ key: "Home" }), body, transcript), { kind: "top" });
  assert.deepEqual(backgroundScrollAction(keyEvent({ key: "End" }), body, transcript), { kind: "bottom" });
  // Composer: only Page Up/Down; arrows/Home/End/Space keep editing the draft.
  assert.deepEqual(backgroundScrollAction(keyEvent({ key: "PageUp" }), composer, transcript), { kind: "page", direction: "previous" });
  for (const key of ["ArrowUp", "ArrowDown", "Home", "End", " "]) assert.equal(backgroundScrollAction(keyEvent({ key }), composer, transcript), null, key);
  assert.equal(backgroundScrollAction(keyEvent({ key: "PageUp", shiftKey: true }), composer, transcript), null, "Shift+PageUp selects text");
  // Native scrolling already works inside the transcript; other controls own their keys.
  assert.equal(backgroundScrollAction(keyEvent({ key: "PageUp" }), transcript, transcript), null);
  assert.equal(backgroundScrollAction(keyEvent({ key: "PageUp" }), transcript.querySelector("p"), transcript), null);
  assert.equal(backgroundScrollAction(keyEvent({ key: " " }), document.querySelector("button"), transcript), null);
  assert.equal(backgroundScrollAction(keyEvent({ key: "PageUp" }), document.querySelector("input"), transcript), null);
  for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { defaultPrevented: true }, { isComposing: true }]) {
    assert.equal(backgroundScrollAction(keyEvent({ key: "PageUp", ...mod }), body, transcript), null, JSON.stringify(mod));
  }
  assert.equal(backgroundScrollAction(keyEvent({ key: "Enter" }), body, transcript), null);
});

// Real hook, stubbed layout: 3000 px of content in a 600 px viewport.
let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.replaceChildren(); });

function stubScroller(el: HTMLElement) {
  let top = 2400;
  Object.defineProperties(el, {
    scrollHeight: { configurable: true, get: () => 3000 },
    clientHeight: { configurable: true, get: () => 600 },
    scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(2400, value)); } },
    getClientRects: { configurable: true, value: () => [{ width: 400, height: 600 }] },
  });
}

async function mount(extraTranscript = false) {
  let controller: Controller | null = null;
  let scroller: HTMLDivElement | null = null;
  function Harness() {
    const ref = useRef<HTMLDivElement>(null);
    const lock = useChatScrollLock({ scrollContainerRef: ref });
    useLayoutEffect(() => { controller = lock; scroller = ref.current; });
    return <div ref={ref} className="chat-transcript"><p>row</p></div>;
  }
  const host = document.createElement("div");
  const composer = document.createElement("textarea");
  composer.setAttribute("data-chat-composer", "true");
  Object.defineProperty(composer, "getClientRects", { value: () => [{ width: 400, height: 40 }] });
  document.body.append(host, composer);
  root = createRoot(host);
  await act(async () => root!.render(<Harness />));
  stubScroller(scroller!);
  if (extraTranscript) {
    const other = document.createElement("div");
    other.className = "chat-transcript";
    stubScroller(other);
    document.body.append(other);
  }
  await act(async () => { controller!.updateFromGeometry(); });
  return { get controller() { return controller!; }, scroller: scroller!, composer };
}

async function press(target: EventTarget, key: string, options: Record<string, unknown> = {}) {
  const event = new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => { target.dispatchEvent(event as unknown as Event); });
  return event;
}

test("Page Up from the page background scrolls the transcript up and holds the reader there", async () => {
  const f = await mount();
  const event = await press(document.body, "PageUp");
  assert.equal(event.defaultPrevented, true);
  assert.ok(f.scroller.scrollTop < 2400, `moved up (scrollTop ${f.scroller.scrollTop})`);
  assert.equal(f.controller.isLocked, true, "stick-to-bottom does not undo the scroll up");
});

test("Page Up/Down from the composer page the conversation (Slack-style)", async () => {
  const f = await mount();
  await press(f.composer, "PageUp");
  const up = f.scroller.scrollTop;
  assert.ok(up < 2400);
  assert.equal(f.controller.isLocked, true);
  await press(f.composer, "PageDown");
  assert.ok(f.scroller.scrollTop > up);
  const arrow = await press(f.composer, "ArrowUp");
  assert.equal(arrow.defaultPrevented, false, "arrows keep editing the draft");
});

test("arrows step, Home goes to the top, End resumes following at the bottom", async () => {
  const f = await mount();
  await press(document.body, "ArrowUp");
  assert.equal(f.scroller.scrollTop, 2352);
  assert.equal(f.controller.isLocked, true);
  await press(document.body, "Home");
  assert.equal(f.scroller.scrollTop, 0);
  await press(document.body, "End");
  assert.equal(f.controller.isFollowing, true);
});

test("with two visible transcripts (split panes) a background key has no single owner", async () => {
  const f = await mount(true);
  const event = await press(document.body, "PageUp");
  assert.equal(event.defaultPrevented, false);
  assert.equal(f.scroller.scrollTop, 2400);
});

test("an open dialog keeps the key", async () => {
  const f = await mount();
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  Object.defineProperty(dialog, "getClientRects", { value: () => [{ width: 10, height: 10 }] });
  document.body.append(dialog);
  const event = await press(document.body, "PageUp");
  assert.equal(event.defaultPrevented, false);
  assert.equal(f.scroller.scrollTop, 2400);
});
