import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { busyClick, installPressFeedback, LOCKED_ATTRIBUTE, MIN_PRESS_MS, PRESSED_ATTRIBUTE, WORKING_ATTRIBUTE } from "./pressFeedback";
import { Button } from "./ui/Button";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  MutationObserver: { configurable: true, value: window.MutationObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
installPressFeedback(document);

const pointer = (type: string, target: Element, init: object = {}) => target.dispatchEvent(
  new window.PointerEvent(type, { bubbles: true, button: 0, isPrimary: true, clientX: 5, clientY: 5, ...init }) as unknown as Event);
const pressed = (element: Element) => element.hasAttribute(PRESSED_ATTRIBUTE);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function mount(node: React.ReactNode) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  return { button: host.querySelector("button")!, host, unmount: () => act(async () => root.unmount()) };
}

test("a button is pressed as soon as it is touched, even one that stops the event, and a quick tap still shows", async () => {
  const { button, host, unmount } = await mount(
    <button onPointerDown={(e) => e.stopPropagation()}><span>Go</span></button>);
  pointer("pointerdown", host.querySelector("span")!);
  assert.equal(pressed(button), true);
  pointer("pointerup", button);
  assert.equal(pressed(button), true);
  await wait(MIN_PRESS_MS + 40);
  assert.equal(pressed(button), false);
  await unmount();
});

test("a quick tap on a page too busy to draw stays pressed until it has been shown", async (t) => {
  const { button, unmount } = await mount(<button>Go</button>);
  let draw!: FrameRequestCallback;
  t.mock.method(document.defaultView!, "requestAnimationFrame", (callback: FrameRequestCallback) => { draw = callback; return 1; });
  pointer("pointerdown", button);
  pointer("pointerup", button);
  await wait(MIN_PRESS_MS + 40);
  assert.equal(pressed(button), true);
  draw(0);
  assert.equal(pressed(button), true);
  await wait(MIN_PRESS_MS + 40);
  assert.equal(pressed(button), false);
  await unmount();
});

test("a scroll, a right click and a disabled button are not presses", async () => {
  const { button, unmount } = await mount(<button>Go</button>);
  pointer("pointerdown", button);
  pointer("pointermove", button, { clientY: 30 });
  assert.equal(pressed(button), false);
  pointer("pointerdown", button);
  pointer("pointercancel", button);
  assert.equal(pressed(button), false);
  pointer("pointerdown", button, { button: 2 });
  assert.equal(pressed(button), false);
  button.disabled = true;
  pointer("pointerdown", button);
  assert.equal(pressed(button), false);
  await unmount();
});

test("a button that disables itself when pressed is marked until it is enabled again", async () => {
  let done!: () => void;
  function Save() {
    const [saving, setSaving] = useState(false);
    done = () => setSaving(false);
    return <button disabled={saving} onClick={() => setSaving(true)}>Save</button>;
  }
  const { button, unmount } = await mount(<Save />);
  await act(async () => { button.click(); });
  assert.equal(button.hasAttribute(LOCKED_ATTRIBUTE), true);
  await act(async () => done());
  assert.equal(button.hasAttribute(LOCKED_ATTRIBUTE), false);
  await unmount();
});

for (const [name, render] of [
  ["busyClick", (run: () => Promise<void>) => <button onClick={(event) => busyClick(event, run)}>Send</button>],
  ["Button", (run: () => Promise<void>) => <Button onClick={run}>Send</Button>],
] as const) {
  test(`${name}: works at once, ignores more taps until done, then runs again`, async () => {
    let runs = 0;
    let finish!: () => void;
    const { button, unmount } = await mount(render(() => { runs++; return new Promise<void>((resolve) => { finish = resolve; }); }));
    button.click();
    assert.equal(button.hasAttribute(WORKING_ATTRIBUTE), true);
    button.click();
    assert.equal(runs, 1);
    finish();
    await wait(0);
    assert.equal(button.hasAttribute(WORKING_ATTRIBUTE), false);
    button.click();
    assert.equal(runs, 2);
    finish();
    await unmount();
  });
}

test("a handler that finishes at once never locks", async () => {
  let runs = 0;
  const { button, unmount } = await mount(<Button onClick={() => { runs++; }}>Next</Button>);
  button.click();
  button.click();
  assert.equal(runs, 2);
  await unmount();
});
