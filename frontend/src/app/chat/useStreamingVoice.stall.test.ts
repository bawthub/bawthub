import assert from "node:assert/strict";
import test from "node:test";
import { TURN_STALL_MS, turnStalled } from "./useStreamingVoice";

test("TASK-3169: a turn the server cancelled (no done frame) ends once silent and drained", () => {
  assert.equal(turnStalled(true, 0, TURN_STALL_MS), true);
  assert.equal(turnStalled(true, 0, TURN_STALL_MS + 5_000), true);
});

test("TASK-3169: a turn still playing or still receiving audio stays open", () => {
  assert.equal(turnStalled(true, 0, TURN_STALL_MS - 1), false, "recent audio frame");
  assert.equal(turnStalled(true, 2.5, TURN_STALL_MS * 3), false, "audio still queued to play");
  assert.equal(turnStalled(false, 0, TURN_STALL_MS * 3), false, "no open turn");
});
