import assert from "node:assert/strict";
import { test } from "node:test";
import { useVoiceCallControls } from "./voiceCallControls";

test("the live guess follows the heard words and a heard word replaces it (TASK-3527)", () => {
  const s = () => useVoiceCallControls.getState();
  s().clearLiveUserText();
  s().setLiveUserPartial("turn of");
  assert.equal(s().liveUserText, "turn of");
  s().setLiveUserPartial("turn off the");
  assert.equal(s().liveUserText, "turn off the");
  s().appendLiveUserText(" turn");
  s().appendLiveUserText(" off");
  assert.equal(s().liveUserText, "turn off");
  s().setLiveUserPartial("the light");
  assert.equal(s().liveUserText, "turn off the light");
  s().setLiveUserPartial("");
  assert.equal(s().liveUserText, "turn off");
  s().clearLiveUserText();
  assert.equal(s().liveUserText, "");
  assert.equal(s().liveUserPartial, "");
});
