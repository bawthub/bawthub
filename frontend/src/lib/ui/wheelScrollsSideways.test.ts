import assert from "node:assert/strict";
import { test } from "node:test";
import { attachWheelScrollsSideways, sidewaysWheelDelta } from "./wheelScrollsSideways";

/** A strip that records its wheel listener, standing in for a DOM node. */
function fakeStrip() {
  let listener: ((event: WheelEvent) => void) | null = null;
  return {
    scrollLeft: 0, scrollWidth: 1400, clientWidth: 1000,
    addEventListener: (_type: string, fn: (event: WheelEvent) => void) => { listener = fn; },
    removeEventListener: (_type: string, fn: (event: WheelEvent) => void) => { if (listener === fn) listener = null; },
    wheel(deltaY: number) {
      let prevented = false;
      listener?.({ deltaX: 0, deltaY, deltaMode: 0, ctrlKey: false, preventDefault: () => { prevented = true; } } as WheelEvent);
      return prevented;
    },
    get attached() { return listener !== null; },
  };
}

test("the listener follows each mounted node: mount, unmount, remount a new node", () => {
  const first = fakeStrip();
  const detachFirst = attachWheelScrollsSideways(first as never);
  assert.ok(first.wheel(100));
  assert.equal(first.scrollLeft, 100);
  detachFirst(); // Home: the bar unmounts
  assert.equal(first.attached, false);
  const second = fakeStrip(); // back on a page: a new node
  attachWheelScrollsSideways(second as never);
  assert.ok(second.wheel(120));
  assert.equal(second.scrollLeft, 120);
  assert.equal(first.scrollLeft, 100);
});

const strip = (scrollLeft: number, scrollWidth = 1400, clientWidth = 1000) => ({ scrollLeft, scrollWidth, clientWidth });
const wheel = (deltaY: number, extra: Partial<WheelEvent> = {}) => ({ deltaX: 0, deltaY, deltaMode: 0, ctrlKey: false, ...extra });

test("a mouse wheel scrolls an overflowing strip sideways", () => {
  assert.equal(sidewaysWheelDelta(wheel(100), strip(0)), 100);
  assert.equal(sidewaysWheelDelta(wheel(-100), strip(200)), -100);
  assert.equal(sidewaysWheelDelta(wheel(3, { deltaMode: 1 }), strip(0)), 48);
});

test("trackpad sideways swipes and pinch-zoom stay native", () => {
  assert.equal(sidewaysWheelDelta(wheel(10, { deltaX: 40 }), strip(0)), null);
  assert.equal(sidewaysWheelDelta(wheel(20, { deltaX: 20 }), strip(0)), null);
  assert.equal(sidewaysWheelDelta(wheel(100, { ctrlKey: true }), strip(0)), null);
});

test("the page scrolls when the strip fits or is at that end", () => {
  assert.equal(sidewaysWheelDelta(wheel(100), strip(0, 1000, 1000)), null);
  assert.equal(sidewaysWheelDelta(wheel(-100), strip(0)), null);
  assert.equal(sidewaysWheelDelta(wheel(100), strip(400)), null);
  assert.equal(sidewaysWheelDelta(wheel(-100), strip(400)), -100);
});
