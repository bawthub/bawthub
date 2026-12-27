import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, HTMLElement: { configurable: true, value: win.HTMLElement },
  requestAnimationFrame: { configurable: true, value: win.requestAnimationFrame.bind(win) },
  cancelAnimationFrame: { configurable: true, value: win.cancelAnimationFrame.bind(win) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let root: Root | undefined;
afterEach(async () => { await act(async () => root?.unmount()); mock.timers.reset(); });

async function render(userAgent: string) {
  Object.defineProperty(win.navigator, "userAgent", { configurable: true, value: userAgent });
  const { default: ComposerAttachButton } = await import("./ComposerAttachButton");
  const calls: string[] = [];
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  root = createRoot(host as unknown as Element);
  await act(async () => root!.render(<ComposerAttachButton
    onPickPhotos={() => calls.push("photos")} onTakePhoto={() => calls.push("camera")} onAttachFiles={() => calls.push("any")}
  />));
  const button = host.querySelector("button")!;
  const hold = async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    await act(async () => {
      button.dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      mock.timers.tick(600);
    });
  };
  return { button, calls, hold, menu: () => win.document.querySelector('[role="menu"]') };
}

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X)";
const ANDROID = "Mozilla/5.0 (Linux; Android 16) Mobile";

test("on an iPhone a tap opens the system menu, not ours", async () => {
  const { button, calls, menu } = await render(IPHONE);
  await act(async () => button.click());
  assert.equal(calls.join(), "any");
  assert.ok(menu() === null);
});

test("on an iPhone a hold opens the system menu when the finger lifts", async () => {
  const { button, calls, hold } = await render(IPHONE);
  const touch = (type: string, touches: object[]) => act(async () => {
    button.dispatchEvent(Object.assign(new win.Event(type, { bubbles: true, cancelable: true }), { touches }));
  });
  await touch("touchstart", [{ clientX: 0, clientY: 0 }]);
  await hold();
  assert.equal(calls.join(), "");
  await touch("touchend", []);
  assert.equal(calls.join(), "any");
});

test("elsewhere a tap opens our menu and a hold goes to photos", async () => {
  const { button, calls, hold, menu } = await render(ANDROID);
  await act(async () => button.click());
  assert.ok(menu());
  assert.equal(calls.join(), "");
  await hold();
  assert.equal(calls.join(), "photos");
});
