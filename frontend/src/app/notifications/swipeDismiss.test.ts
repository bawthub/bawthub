import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SWIPE_DISMISS_PX, SWIPE_FLICK_MIN_PX, SWIPE_FLICK_VELOCITY, SWIPE_SLOP_PX, SWIPE_VELOCITY_STALE_MS,
  isSwipeGesture, isUpwardDrag, releaseVelocity, swipeOffset, swipeOutcome,
} from "./swipeDismiss";

test("small movement stays a tap", () => {
  assert.equal(swipeOutcome(0, 0, 0), "tap");
  assert.equal(swipeOutcome(3, -(SWIPE_SLOP_PX - 4), -2), "tap");
  assert.equal(isSwipeGesture(0, -SWIPE_SLOP_PX), true);
});

test("upward travel past the distance threshold dismisses", () => {
  assert.equal(swipeOutcome(0, -SWIPE_DISMISS_PX, 0), "dismiss");
  assert.equal(swipeOutcome(10, -80, 0), "dismiss");
  assert.equal(swipeOutcome(0, -(SWIPE_DISMISS_PX - 1), -0.1), "snap");
});

test("a short fast flick dismisses, a short slow drag snaps back", () => {
  assert.equal(swipeOutcome(0, -SWIPE_FLICK_MIN_PX, -SWIPE_FLICK_VELOCITY), "dismiss");
  assert.equal(swipeOutcome(0, -SWIPE_FLICK_MIN_PX, -(SWIPE_FLICK_VELOCITY - 0.1)), "snap");
  assert.equal(swipeOutcome(0, -(SWIPE_FLICK_MIN_PX - 1), -3), "snap");
});

test("downward and sideways gestures never dismiss", () => {
  assert.equal(swipeOutcome(0, 80, 2), "snap");
  assert.equal(swipeOutcome(120, -40, -1), "snap");
  assert.equal(swipeOutcome(-60, -10, -1), "snap");
});

test("the pill only follows the finger upward", () => {
  assert.equal(swipeOffset(-30), -30);
  assert.equal(swipeOffset(25), 0);
});

test("a short drag that paused before release snaps back instead of flicking", () => {
  // down y=100 @0, move y=80 @20 (1 px/ms up), release y=80 @2020.
  assert.equal(swipeOutcome(0, -20, releaseVelocity(-1, 20, 2020)), "snap");
  assert.equal(swipeOutcome(0, -20, releaseVelocity(-1, 20, 20 + SWIPE_VELOCITY_STALE_MS)), "dismiss");
});

test("only upward-dominant drags move the pill", () => {
  assert.equal(isUpwardDrag(60, -12), false);
  assert.equal(isUpwardDrag(-5, -30), true);
  assert.equal(isUpwardDrag(0, 20), false);
});
