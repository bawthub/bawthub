/** Which window a popup opens in, and when Escape may close it. */
import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { PopupShell } from "./PopupShell";

test("PopupShell with ownerDocument renders in that window and leaves the page unlocked", async (t) => {
  const pip = new Window({ url: "https://example.test/pip" });
  t.after(() => pip.happyDOM.close());
  const { unmount } = await mountTest(
    <PopupShell label="Voice" onClose={() => {}} ownerDocument={pip.document as unknown as Document}><button type="button">pick</button></PopupShell>,
  );
  assert.ok(pip.document.querySelector('[role="dialog"][aria-label="Voice"]'), "picker is in the pop-out window");
  assert.ok(win.document.querySelector('[role="dialog"][aria-label="Voice"]') === null, "not in the opener page");
  assert.notEqual(win.document.body.style.overflow, "hidden", "page scroll is not locked for a pop-out popup");
  await unmount();
});

test("a keyboard popup fills exactly the visible area, with no home-indicator gap above the keyboard", async (t) => {
  const viewport = Object.assign(new win.EventTarget(), { offsetTop: 0, height: 844 });
  Object.defineProperty(win, "visualViewport", { configurable: true, value: viewport });
  const tall = win.innerHeight;
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 844 });
  t.after(() => {
    Reflect.deleteProperty(win, "visualViewport");
    Object.defineProperty(win, "innerHeight", { configurable: true, value: tall });
  });
  const { unmount } = await mountTest(<PopupShell label="Reply" onClose={() => {}} presentation="fullscreen" keyboardViewport>Text</PopupShell>);
  const style = () => (win.document.querySelector("[data-viewport-overlay]") as unknown as HTMLElement).style;
  const area = () => [style().top, style().height, style().getPropertyValue("--popup-visible-height"), style().getPropertyValue("--popup-covered-bottom")];
  assert.deepEqual(area(), ["0px", "844px", "844px", "0px"]);
  // iOS scrolls the page to the box as the keyboard opens.
  await act(async () => { Object.assign(viewport, { offsetTop: 40, height: 460 }); viewport.dispatchEvent(new win.Event("resize")); });
  assert.deepEqual(area(), ["40px", "460px", "460px", "344px"]);
  // An iOS home-screen app shrinks the window as well.
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 416 });
  await act(async () => { Object.assign(viewport, { offsetTop: 0, height: 416 }); viewport.dispatchEvent(new win.Event("resize")); });
  assert.deepEqual(area(), ["0px", "416px", "416px", "428px"]);
  // Turned sideways and back with the keyboard still up.
  const width = win.innerWidth;
  const turn = (innerWidth: number, height: number) => act(async () => {
    Object.defineProperty(win, "innerWidth", { configurable: true, value: innerWidth });
    Object.defineProperty(win, "innerHeight", { configurable: true, value: height });
    Object.assign(viewport, { height }); viewport.dispatchEvent(new win.Event("resize"));
  });
  await turn(width + 400, 110); await turn(width, 416);
  assert.deepEqual(area(), ["0px", "416px", "416px", "428px"]);
  await unmount();
});

test("in an iPhone home-screen app every popup follows the visible area; elsewhere only the ones that ask", async (t) => {
  const viewport = Object.assign(new win.EventTarget(), { offsetTop: 0, height: 416, scale: 1 });
  Object.defineProperty(win, "visualViewport", { configurable: true, value: viewport });
  const agent = win.navigator.userAgent;
  Object.defineProperty(globalThis, "screen", { configurable: true, value: { width: 402, height: 874 } });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "screen");
    Reflect.deleteProperty(win, "visualViewport");
    Reflect.deleteProperty(win.navigator, "standalone");
    Object.defineProperty(win.navigator, "userAgent", { configurable: true, value: agent });
  });
  const height = async () => {
    const { unmount } = await mountTest(<PopupShell label="Add" onClose={() => {}}>Text</PopupShell>);
    const value = (win.document.querySelector("[data-viewport-overlay]") as unknown as HTMLElement).style.height;
    await unmount();
    return value;
  };
  assert.equal(await height(), "");
  Object.defineProperty(win.navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X)" });
  Object.defineProperty(win.navigator, "standalone", { configurable: true, value: true });
  assert.equal(await height(), "416px");
});

test("Escape closes a popup, but not while it is saving or while its guard has something to undo first", async () => {
  let closed = 0;
  const press = () => act(async () => {
    win.document.querySelector('[role="dialog"]')!.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  const popup = (props: Partial<React.ComponentProps<typeof PopupShell>>) =>
    <PopupShell label="Edit" onClose={() => { closed += 1; }} {...props}><button type="button">Save</button></PopupShell>;
  const { rerender } = await mountTest(popup({ closeDisabled: true }));
  await press();
  assert.equal(closed, 0, "saving");
  await rerender(popup({ escapeGuard: () => false }));
  await press();
  assert.equal(closed, 0, "guarded");
  await rerender(popup({}));
  await press();
  assert.equal(closed, 1);
});
