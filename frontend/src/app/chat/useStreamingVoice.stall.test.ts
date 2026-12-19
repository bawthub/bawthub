import assert from "node:assert/strict";
import test from "node:test";
import { TURN_STALL_MS, reconnectDelayMs, speechActive, turnStalled } from "./voice/speechTiming";

test("TASK-3003: right after a page load, nothing counts as speaking until audio has played", () => {
  for (const now of [0, 300, 738, 899]) assert.equal(speechActive(false, now, null), false, `t=${now}`);
  assert.equal(speechActive(true, 100, null), true, "audio busy");
  assert.equal(speechActive(false, 1_500, 1_000), true, "within the hangover after audio");
  assert.equal(speechActive(false, 2_000, 1_000), false, "hangover over");
});

test("TASK-3169: a turn the server cancelled (no done frame) ends once silent and drained", () => {
  assert.equal(turnStalled(true, 0, TURN_STALL_MS), true);
  assert.equal(turnStalled(true, 0, TURN_STALL_MS + 5_000), true);
});

test("TASK-3169: a turn still playing or still receiving audio stays open", () => {
  assert.equal(turnStalled(true, 0, TURN_STALL_MS - 1), false, "recent audio frame");
  assert.equal(turnStalled(true, 2.5, TURN_STALL_MS * 3), false, "audio still queued to play");
  assert.equal(turnStalled(false, 0, TURN_STALL_MS * 3), false, "no open turn");
});

test("TASK-3479: the TTS listener keeps reconnecting with capped backoff", () => {
  assert.equal(reconnectDelayMs(0), 1500);
  assert.equal(reconnectDelayMs(1), 3000);
  assert.equal(reconnectDelayMs(20), 30_000);
});
