import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { StopProvenance } from "./turns/stopTurn";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let clock = 0;
mock.method(performance, "now", () => clock);
mock.module("./ActiveTurnTimer", { defaultExport: () => null });
mock.module("@/lib/motion", { namedExports: { useMotionVisibility: () => () => {} } });

let ComposerStopButton: typeof import("./ComposerStopButton").default;
let createRoot: typeof import("react-dom/client").createRoot;
let STOP_SETTLE_MS: number;
before(async () => {
  ({ default: ComposerStopButton } = await import("./ComposerStopButton"));
  ({ createRoot } = await import("react-dom/client"));
  ({ STOP_SETTLE_MS } = await import("./turns/stopGuard"));
});
beforeEach(() => { clock = 10_000; });

async function fixture() {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const stops: StopProvenance[] = [];
  const chatOpenedAtRef = { current: clock as number | null };
  const render = (bot: string) => act(async () => root.render(
    <ComposerStopButton key={bot} selectedBot={bot} stopping={false} turnActive
      chatOpenedAtRef={chatOpenedAtRef} onStop={(p) => { stops.push(p); }} />,
  ));
  await render("fixture-a");
  const button = () => host.querySelector<HTMLButtonElement>('[aria-label="Stop turn"]')!;
  const press = (detail: number, pointerType?: string) => act(async () => {
    const event = new win.MouseEvent("click", { bubbles: true, cancelable: true, detail }) as unknown as MouseEvent & { pointerType?: string };
    if (pointerType) Object.defineProperty(event, "pointerType", { value: pointerType });
    button().dispatchEvent(event);
  });
  return { stops, chatOpenedAtRef, render, button, press,
    dispose: async () => { await act(async () => root.unmount()); host.remove(); } };
}

test("a tap that lands as Stop appears is dropped (the slot New chat had)", async () => {
  const f = await fixture();
  try {
    clock += 120; await f.press(1, "touch");
    clock += STOP_SETTLE_MS - 200; await f.press(1, "touch");
    assert.equal(f.stops.length, 0);
  } finally { await f.dispose(); }
});

test("a deliberate tap on a settled Stop stops, with its provenance", async () => {
  const f = await fixture();
  try {
    f.chatOpenedAtRef.current = clock - 2_000;
    clock += STOP_SETTLE_MS + 300; await f.press(1, "touch");
    assert.deepEqual(f.stops, [{
      input: "pointer", pointer_type: "touch", chat_open_ms: STOP_SETTLE_MS + 2_300, visible_ms: STOP_SETTLE_MS + 300, resumed_ms: null,
    }]);
  } finally { await f.dispose(); }
});

test("the DEV repro's 1 s tap after the chat opens is dropped too", async () => {
  const f = await fixture();
  try {
    clock += 1_000; await f.press(1, "touch");
    assert.equal(f.stops.length, 0);
  } finally { await f.dispose(); }
});

test("waking the app on a busy chat restarts the guard and is recorded", async () => {
  const f = await fixture();
  try {
    clock += 600_000; // Stop has been on screen for minutes before the phone slept
    await act(async () => { win.dispatchEvent(new win.CustomEvent("app:resync", { detail: { reason: "wake" } })); });
    clock += 300; await f.press(1, "touch");
    assert.equal(f.stops.length, 0, "the first tap after waking is dropped");
    clock += STOP_SETTLE_MS; await f.press(1, "touch");
    assert.equal(f.stops.length, 1);
    assert.equal(f.stops[0].resumed_ms, STOP_SETTLE_MS + 300);
    assert.equal(f.stops[0].visible_ms, 600_000 + STOP_SETTLE_MS + 300);
  } finally { await f.dispose(); }
});

test("an unfold or rotation relayout restarts the guard", async () => {
  const f = await fixture();
  try {
    clock += 60_000;
    await act(async () => { win.dispatchEvent(new win.Event("resize")); });
    clock += 400; await f.press(1, "touch");
    assert.equal(f.stops.length, 0);
    clock += STOP_SETTLE_MS; await f.press(1, "touch");
    assert.equal(f.stops.length, 1);
    assert.equal(f.stops[0].resumed_ms, null);
  } finally { await f.dispose(); }
});

test("Enter or Space on a settled, focused Stop still stops and is recorded as keyboard", async () => {
  const f = await fixture();
  try {
    clock += STOP_SETTLE_MS; await f.press(0);
    assert.equal(f.stops.length, 1);
    assert.equal(f.stops[0].input, "keyboard");
    assert.equal(f.stops[0].pointer_type, null);
  } finally { await f.dispose(); }
});

test("switching bots mounts a fresh Stop: focus does not carry and the guard restarts", async () => {
  const f = await fixture();
  try {
    clock += 5_000;
    const first = f.button(); await act(async () => first.focus());
    assert.ok(document.activeElement === first);
    await f.render("fixture-b");
    assert.ok(f.button() !== first, "a new button element for the new bot");
    assert.ok(document.activeElement !== f.button(), "focus is not on the new bot's Stop");
    clock += 100; await f.press(0);
    assert.equal(f.stops.length, 0, "an Enter right after the switch is dropped");
    clock += STOP_SETTLE_MS; await f.press(0);
    assert.equal(f.stops.length, 1);
  } finally { await f.dispose(); }
});

test("TASK-3227: Stop carries the word Stop for wide rows only, and has no voice-only mode", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <ComposerStopButton selectedBot="fixture-v" stopping={false} turnActive
      chatOpenedAtRef={{ current: clock }} onStop={() => {}} />,
  ));
  const button = host.querySelector<HTMLButtonElement>("button")!;
  assert.equal(button.getAttribute("aria-label"), "Stop turn");
  assert.equal(button.getAttribute("title"), "Stop turn");
  const word = [...button.querySelectorAll("span[aria-hidden]")].find((span) => span.textContent === "Stop");
  assert.ok(word, "the word Stop is in the button");
  assert.match(word!.className, /^!hidden .*@\[44rem\]\/composer:!inline-flex/);
  assert.match(button.className, /border-red-400/);
  await act(async () => root.unmount());
  host.remove();
});
