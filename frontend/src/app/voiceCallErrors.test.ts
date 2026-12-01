import assert from "node:assert/strict";
import { test } from "node:test";
import { voiceDisconnectMessage, voiceStartupMessage } from "./voiceCallErrors";
import { toWsUrl } from "./useBackendServerUrl";

test("voice sockets use explicit ws/wss schemes", () => {
  assert.equal(toWsUrl("https://voice.test/api") + "/v1/realtime", "wss://voice.test/api/v1/realtime");
  assert.equal(toWsUrl("http://localhost:8000"), "ws://localhost:8000");
});
test("server close reason survives in the user-facing error", () => {
  assert.match(voiceDisconnectMessage({ code: 1013, reason: "Voice admission paused" }), /Voice admission paused.*1013/);
});
test("abnormal disconnect reports missing reason honestly", () => {
  assert.match(voiceDisconnectMessage({ code: 1006, reason: "" }), /1006.*did not provide a reason/);
});
test("even an unsolicited normal close is visible", () => {
  assert.match(voiceDisconnectMessage({ code: 1000, reason: "" }), /disconnected.*1000/);
});
test("microphone rejection keeps its actual error", () => {
  assert.match(voiceStartupMessage(new DOMException("Permission denied", "NotAllowedError")), /Could not start voice call: Permission denied/);
});
