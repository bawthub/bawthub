import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { SETTLE_MS, installKeyboardFocusRelease, KEYBOARD_GONE_MS } from "./keyboardFocusRelease";

const ANDROID = "Mozilla/5.0 (Linux; Android 16; wv) Mobile";
const real = {
  window: Object.getOwnPropertyDescriptor(globalThis, "window"),
  document: Object.getOwnPropertyDescriptor(globalThis, "document"),
  navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
};
let stop = () => {};
beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"] }));
afterEach(() => {
  stop();
  mock.timers.reset();
  for (const [name, was] of Object.entries(real)) {
    if (was) Object.defineProperty(globalThis, name, was);
    else delete (globalThis as Record<string, unknown>)[name];
  }
});

/** A page with its message box focused and the keyboard closed. */
function page(userAgent = ANDROID) {
  const vv = Object.assign(new EventTarget(), { height: 868, scale: 1 });
  const win = { visualViewport: vv, innerWidth: 412 };
  const field = { tagName: "TEXTAREA", blur() { doc.activeElement = null; } };
  const doc = Object.assign(new EventTarget(), { activeElement: field as typeof field | null, hasFocus: (): boolean => true });
  const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, value });
  set("window", win);
  set("document", doc);
  set("navigator", { userAgent });
  stop = installKeyboardFocusRelease();
  return {
    doc,
    size(height: number, width = win.innerWidth) {
      win.innerWidth = width;
      vv.height = height;
      vv.dispatchEvent(new Event("resize"));
    },
    settle: () => mock.timers.tick(KEYBOARD_GONE_MS),
    typing: () => doc.activeElement !== null,
  };
}

test("hiding the keyboard lets go of the message box", () => {
  const p = page();
  p.size(584);
  p.settle();
  assert.equal(p.typing(), true);
  p.size(868);
  assert.equal(p.typing(), true);
  p.settle();
  assert.equal(p.typing(), false);
});

test("a keyboard hidden after folding with it open lets go too", () => {
  const p = page();
  p.size(584);
  p.size(480, 691);
  mock.timers.tick(SETTLE_MS);
  assert.equal(p.typing(), true);
  p.size(805);
  p.settle();
  assert.equal(p.typing(), false);
});

test("folding, turning and a moment without the keyboard keep the typing", () => {
  const p = page();
  p.size(584);
  // The sizes an Android device went through, with the time to the next one.
  const seen: [number, number, number][] = [
    [584, 691, 428], [805, 691, 199], [468, 691, 6000],
    [468, 412, 226], [868, 412, 126], [820, 412, 1626], [868, 412, 1265], [584, 412, 6000],
    [388, 892, 1476], [175, 892, 6000],
    [175, 412, 342], [868, 412, 155], [584, 412, 6000],
  ];
  for (const [height, width, ms] of seen) {
    p.size(height, width);
    mock.timers.tick(ms);
  }
  p.size(868);
  p.size(584);
  p.settle();
  assert.equal(p.typing(), true);
});

test("a small dictation bar in place of the keyboard keeps the typing", () => {
  const p = page();
  p.size(584);
  p.size(790);
  p.settle();
  assert.equal(p.typing(), true);
});

test("leaving the app and coming back keeps the typing", () => {
  const p = page();
  p.size(584);
  p.settle();
  p.doc.dispatchEvent(new Event("visibilitychange"));
  mock.timers.tick(60_000);
  p.doc.dispatchEvent(new Event("visibilitychange"));
  p.size(868);
  mock.timers.tick(1400);
  p.size(584);
  mock.timers.tick(SETTLE_MS);
  assert.equal(p.typing(), true);
  p.size(868);
  p.settle();
  assert.equal(p.typing(), false);
});

for (const type of ["focusin", "pointerdown"]) {
  test(`going back to a field just after the keyboard hides keeps the typing (${type})`, () => {
    const p = page();
    p.size(584);
    p.size(868);
    mock.timers.tick(KEYBOARD_GONE_MS - 20);
    const event = new Event(type);
    Object.defineProperty(event, "target", { value: p.doc.activeElement });
    p.doc.dispatchEvent(event);
    mock.timers.tick(300);
    assert.equal(p.typing(), true);
    p.size(584);
    p.settle();
    p.size(868);
    p.settle();
    assert.equal(p.typing(), false);
  });
}

test("another window taking the keyboard keeps the typing", () => {
  const p = page();
  p.size(584);
  p.doc.hasFocus = () => false;
  p.size(868);
  p.settle();
  assert.equal(p.typing(), true);
});

test("other systems are left alone", () => {
  const p = page("Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X)");
  p.size(416);
  p.size(812);
  p.settle();
  assert.equal(p.typing(), true);
});
