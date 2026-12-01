import assert from "node:assert/strict";
import test from "node:test";
import { shouldShowInFlightBubble } from "./inFlightGrace";

test("keeps the painted bubble visible on the first terminal render", () => {
  assert.equal(
    shouldShowInFlightBubble({
      isInFlight: false,
      graceActive: false,
      wasInFlight: true,
    }),
    true,
    "the effect has not enabled grace yet, so prior visibility must bridge this frame",
  );
});

test("keeps the bubble visible while the timed grace is active", () => {
  assert.equal(
    shouldShowInFlightBubble({
      isInFlight: false,
      graceActive: true,
      wasInFlight: true,
    }),
    true,
  );
});

test("hides a bubble that was never active or whose grace expired", () => {
  assert.equal(
    shouldShowInFlightBubble({
      isInFlight: false,
      graceActive: false,
      wasInFlight: false,
    }),
    false,
  );
});
