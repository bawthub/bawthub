import assert from "node:assert/strict";
import test from "node:test";
import { eventLaneInset } from "./notificationPlacement";

test("notices clear the header controls only where a centred row still has room", () => {
  // Wide: clear of a 140px control group.
  assert.equal(eventLaneInset(1440, 40, 1300), 148);
  // Phones: the full width, over the bell, instead of the space beside it.
  for (const width of [320, 390, 430]) assert.equal(eventLaneInset(width, 8, width - 145), 8);
  // Collapsed panel: only the 40px handle remains.
  assert.equal(eventLaneInset(390, 8, 350), 8);
  // Not sharing the bar (below placement, event log, no controls).
  assert.equal(eventLaneInset(390, 8, null), 8);
  assert.equal(eventLaneInset(390, 8, 2000), 8);
});
