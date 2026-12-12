import assert from "node:assert/strict";
import test from "node:test";
import { callNotificationStatus } from "./callNotification";

test("the notification reads Muted, Thinking, Talking, Paused or Listening", () => {
  assert.equal(callNotificationStatus("speaking_tts", true), "Muted");
  assert.equal(callNotificationStatus("waiting_llm", true, true), "Muted");
  assert.equal(callNotificationStatus("speaking_tts", false), "Talking");
  assert.equal(callNotificationStatus("waiting_llm", false), "Thinking");
  assert.equal(callNotificationStatus("streaming_text", false, true), "Thinking");
  for (const phase of ["idle", "listening", "captured", "review", null] as const) {
    assert.equal(callNotificationStatus(phase as never, false), "Listening");
    assert.equal(callNotificationStatus(phase as never, false, true), "Paused");
  }
});
