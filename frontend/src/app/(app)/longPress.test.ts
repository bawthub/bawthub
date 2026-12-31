import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { LONG_PRESS_DELAY_MS, LongPressGesture, type LongPressPointer } from "./longPress";

// TASK-1540: the rail's press-and-hold, shared with the board fleet strip.

const el = { id: "card" } as unknown as HTMLElement;
const touch = (over: Partial<LongPressPointer> = {}): LongPressPointer => ({
  pointerId: 1, pointerType: "touch", button: 0, clientX: 100, clientY: 50, currentTarget: el, ...over,
});

let fired: HTMLElement[];
let gesture: LongPressGesture;
beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  fired = [];
  gesture = new LongPressGesture((target) => fired.push(target));
});
afterEach(() => mock.timers.reset());

test("a still hold fires once, on the pressed element, and swallows the next click", () => {
  assert.equal(gesture.down(touch()), true);
  mock.timers.tick(LONG_PRESS_DELAY_MS - 1);
  assert.equal(fired.length, 0);
  mock.timers.tick(1);
  assert.equal(fired.length, 1);
  assert.ok(fired[0] === el);
  assert.equal(gesture.up(touch()), true, "up reports the hold so the caller skips its tap");
  assert.equal(gesture.consumeClick(), true);
  assert.equal(gesture.consumeClick(), false, "only the one click after the hold");
});

test("jitter under the tolerance still holds", () => {
  gesture.down(touch());
  gesture.move(touch({ clientX: 105, clientY: 54 })); // ~6.4px
  mock.timers.tick(LONG_PRESS_DELAY_MS);
  assert.equal(fired.length, 1);
});

for (const [axis, move] of [["sideways", { clientX: 108 }], ["vertical", { clientY: 58 }]] as const) {
  test(`a ${axis} pan of 8px cancels the pending hold`, () => {
    gesture.down(touch());
    gesture.move(touch(move));
    mock.timers.tick(LONG_PRESS_DELAY_MS * 2);
    assert.ok(fired.length === 0);
    assert.equal(gesture.up(touch()), false);
    assert.equal(gesture.consumeClick(), false, "the tap after a pan is not swallowed");
  });
}

test("pointercancel (the browser took the pan) cancels it", () => {
  gesture.down(touch());
  gesture.cancel();
  mock.timers.tick(LONG_PRESS_DELAY_MS * 2);
  assert.ok(fired.length === 0);
  assert.equal(gesture.active, false);
});

test("a quick tap is a tap", () => {
  gesture.down(touch());
  mock.timers.tick(120);
  assert.equal(gesture.up(touch()), false);
  mock.timers.tick(LONG_PRESS_DELAY_MS);
  assert.ok(fired.length === 0);
  assert.equal(gesture.consumeClick(), false);
});

test("mouse and secondary buttons never arm: a mouse has right-click", () => {
  assert.equal(gesture.down(touch({ pointerType: "mouse" })), false);
  assert.equal(gesture.down(touch({ button: 2 })), false);
  mock.timers.tick(LONG_PRESS_DELAY_MS * 2);
  assert.ok(fired.length === 0);
});

test("another pointer's moves and release don't touch this press", () => {
  gesture.down(touch());
  gesture.move(touch({ pointerId: 2, clientX: 300 }));
  assert.equal(gesture.up({ pointerId: 2 }), false);
  mock.timers.tick(LONG_PRESS_DELAY_MS);
  assert.equal(fired.length, 1);
});

test("a new press clears the last hold's pending click", () => {
  gesture.down(touch());
  mock.timers.tick(LONG_PRESS_DELAY_MS);
  gesture.up(touch());
  gesture.down(touch({ pointerType: "mouse" })); // no click arrived (e.g. the finger slid off)
  assert.equal(gesture.consumeClick(), false);
});

test("the latest handler is the one called", () => {
  const later: HTMLElement[] = [];
  gesture.down(touch());
  gesture.setHandler((target) => later.push(target));
  mock.timers.tick(LONG_PRESS_DELAY_MS);
  assert.ok(fired.length === 0);
  assert.ok(later.length === 1 && later[0] === el);
});

test("a touch hold's contextmenu fires the pending hold once; a right-click is not a hold", () => {
  assert.equal(gesture.contextMenu(), false);
  gesture.down(touch());
  assert.equal(gesture.contextMenu(), true);
  mock.timers.tick(LONG_PRESS_DELAY_MS);
  assert.equal(fired.length, 1);
  gesture.up(touch());
  assert.equal(gesture.contextMenu(), true); // some browsers raise it on release
  assert.equal(fired.length, 1);
  gesture.down(touch({ pointerType: "mouse", button: 2 }));
  assert.equal(gesture.contextMenu(), false);
});
