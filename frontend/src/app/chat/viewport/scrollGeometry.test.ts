import assert from "node:assert/strict";
import test from "node:test";
import { Virtualizer } from "@tanstack/react-virtual";
import { configureChatVirtualizer } from "./configureChatVirtualizer";
import { followRoomFloor, isBrowserJumpUp, isUserLeavingBottom, isUserPositionChange, requiredScrollFloor } from "./scrollGeometry";
import { resolveChatScrollSnapshot } from "./useChatScrollLock";

test("shrink below a reader with sufficient content leaves no artificial floor", () => {
  assert.equal(requiredScrollFloor(3000, 1000, 600), 0);
});
test("only the current anchor deficit is preserved, not the old transcript peak", () => {
  assert.equal(requiredScrollFloor(2000, 1500, 600), 2100);
  assert.equal(requiredScrollFloor(2000, 1400, 600), 0);
  assert.equal(requiredScrollFloor(2000, 1400.6, 600), 0);
  assert.equal(requiredScrollFloor(2300, 1500, 600), 0);
});
test("a stale anchor cannot create multiple screens of blank space", () => {
  assert.equal(requiredScrollFloor(2000, 9000, 600), 2600);
});
test("Safari negative overscroll cannot create a negative floor", () => {
  assert.equal(requiredScrollFloor(2000, -30, 600), 0);
});
test("TASK-1101: live-turn shrink keeps the followed bottom as room", () => {
  assert.equal(followRoomFloor(2000, 2250, 800), 2250);
});
test("TASK-1101: growth fills follow room before it reaches zero", () => {
  assert.equal(followRoomFloor(2200, 2250, 800), 2250);
  assert.equal(followRoomFloor(2250, 2250, 800), 0);
  assert.equal(followRoomFloor(2400, 2250, 800), 0);
});
test("TASK-1101: follow room is capped at half a viewport", () => {
  assert.equal(followRoomFloor(2000, 3500, 800), 2400);
});
test("follow floor preserves fractional settlement progress without rounding room up", () => {
  assert.equal(followRoomFloor(2000, 2250.35, 800), 2250.35);
  assert.equal(followRoomFloor(2000, 2249.75, 800), 2249.75);
});
test("TASK-1101: sub-pixel and negative room produce no floor", () => {
  assert.equal(followRoomFloor(2000, 2000.3, 800), 0);
  assert.equal(followRoomFloor(2000, 1500, 800), 0);
});
test("completion clamp during momentum is not a user return to bottom", () => {
  const previous = { scrollTop: 1500, scrollHeight: 2400, clientHeight: 600 };
  const geometry = { scrollTop: 1200, scrollHeight: 1800, clientHeight: 600 };
  const userIntent = isUserPositionChange(previous, geometry, true, false, -1);
  assert.equal(userIntent, false);
  assert.equal(resolveChatScrollSnapshot({ geometry, userIntent,
    previousSnapshot: { mode: "locked", isAtBottom: false, bottomDistance: 300 },
  }).mode, "locked");
});
test("keyboard resize and programmatic corrections cannot impersonate user movement", () => {
  const previous = { scrollTop: 1000, scrollHeight: 2400, clientHeight: 600 };
  assert.equal(isUserPositionChange(previous, { ...previous, clientHeight: 400, scrollTop: 1200 }, true, false), false);
  assert.equal(isUserPositionChange(previous, { ...previous, scrollTop: 1200 }, true, true), false);
  assert.equal(isUserPositionChange(previous, { ...previous, scrollTop: 1200 }, true, false), true);
});
test("scrolling against a growing stream reanchors only in the gesture direction", () => {
  const previous = { scrollTop: 1000, scrollHeight: 2400, clientHeight: 600 };
  const growing = { scrollTop: 880, scrollHeight: 2500, clientHeight: 600 };
  assert.equal(isUserPositionChange(previous, growing, true, false, -1), true);
  assert.equal(isUserPositionChange(previous, growing, true, false, 1), false);
  assert.equal(isUserPositionChange(previous, growing, true, false, 0), false);
  assert.equal(isUserPositionChange(previous, growing, false, false, -1), false);
});
test("late iOS momentum past the intent window still moves a locked reader's anchor", () => {
  const previous = { scrollTop: 4954, scrollHeight: 7660, clientHeight: 750 };
  const coasting = { ...previous, scrollTop: 4597 };
  assert.equal(isUserPositionChange(previous, coasting, false, false, 0, true), true);
  // Following readers still need real intent to lock.
  assert.equal(isUserPositionChange(previous, coasting, false, false, 0, false), false);
  // Native scrolling during growth can move the held anchor; a clamp can't.
  assert.equal(isUserPositionChange(previous, { ...coasting, scrollHeight: 7300 }, false, false, -1, true), true);
  assert.equal(isUserPositionChange(previous, { ...coasting, scrollHeight: 5347 }, false, false, 0, true), false);
  assert.equal(isUserPositionChange(previous, { ...coasting, clientHeight: 500 }, false, false, 0, true), false);
  assert.equal(isUserPositionChange(previous, coasting, false, true, 0, true), false);
});
test("a small deliberate scroll-up leaves the bottom even inside the re-follow threshold", () => {
  const bottom = { scrollTop: 1200, scrollHeight: 1800, clientHeight: 600 };
  const nudged = { ...bottom, scrollTop: 1160 };
  assert.equal(isUserLeavingBottom(bottom, nudged, true, false, -1), true);
  assert.equal(isUserLeavingBottom(bottom, nudged, true, false, 0), true);
  // TASK-2687: without input (wheel, key, touch, scrollbar press) even a move
  // over stable geometry is layout, e.g. turn completion; it never detaches.
  assert.equal(isUserLeavingBottom(bottom, nudged, false, false, 0), false);
  assert.equal(isUserLeavingBottom(bottom, { ...nudged, scrollHeight: 1840 }, true, false, 0), true);
  // TASK-2687: a tool-card collapse clamp plus stream growth before one scroll
  // event drops scrollTop and ends off the bottom with no gesture: not the reader.
  assert.equal(isUserLeavingBottom(bottom, { ...nudged, scrollHeight: 1840 }, false, false, 0), false);
  assert.equal(isUserLeavingBottom(bottom, { scrollTop: 1100, scrollHeight: 1760, clientHeight: 600 }, false, false, 0), false);
  // Our own writes and a current downward gesture never count as leaving.
  assert.equal(isUserLeavingBottom(bottom, nudged, true, true, -1), false);
  assert.equal(isUserLeavingBottom(bottom, nudged, true, false, 1), false);
  assert.equal(isUserLeavingBottom(bottom, { ...nudged, clientHeight: 640 }, true, false, -1), false);
  // Sub-pixel jitter and Safari overscroll bounce-back stay at the bottom.
  assert.equal(isUserLeavingBottom(bottom, { ...bottom, scrollTop: 1199 }, true, false, -1), false);
  assert.equal(isUserLeavingBottom({ ...bottom, scrollTop: 1230 }, { ...bottom, scrollTop: 1215 }, true, false, 0), false);
  // A shrink clamp lowers scrollTop with scrollHeight: not the reader.
  const shrink = { scrollTop: 1120, scrollHeight: 1720, clientHeight: 600 };
  assert.equal(isUserLeavingBottom(bottom, shrink, true, false, -1), false);
  assert.equal(isUserLeavingBottom(bottom, { ...shrink, scrollTop: 1100 }, true, false, -1), true);
});
test("the installed virtualizer reads the disabled INSTANCE compensation callback", () => {
  const instance = new Virtualizer<HTMLDivElement, Element>({
    count: 2, getScrollElement: () => null, estimateSize: () => 100,
    scrollToFn: () => {}, observeElementRect: () => {}, observeElementOffset: () => {},
  });
  configureChatVirtualizer(instance);
  assert.equal(instance.options.anchorTo, "start");
  assert.equal(instance.shouldAdjustScrollPositionOnItemSizeChange?.(
    { index: 0, key: 0, start: 0, end: 100, size: 100, lane: 0 }, 50, instance,
  ), false);
});

test("the browser's own jump leaves the bottom; layout slips do not (TASK-3903)", () => {
  const bottom = { scrollTop: 1291, scrollHeight: 2008, clientHeight: 717 };
  // Measured with Chrome's Find on a match 740 px above the pane.
  assert.equal(isBrowserJumpUp(bottom, { ...bottom, scrollTop: 235 }, false), true);
  // TASK-2831: the status strip left and came back within a frame.
  assert.equal(isBrowserJumpUp(bottom, { ...bottom, scrollTop: 1259 }, false), false);
  // Our own write, content or pane that changed size, and a move down.
  assert.equal(isBrowserJumpUp(bottom, { ...bottom, scrollTop: 235 }, true), false);
  assert.equal(isBrowserJumpUp(bottom, { ...bottom, scrollTop: 235, scrollHeight: 1600 }, false), false);
  assert.equal(isBrowserJumpUp(bottom, { ...bottom, scrollTop: 900, clientHeight: 500 }, false), false);
  assert.equal(isBrowserJumpUp({ ...bottom, scrollTop: 235 }, bottom, false), false);
});
