import assert from "node:assert/strict";
import { test } from "node:test";
import { voiceDisconnectMessage, voiceStartupMessage } from "./voiceCallErrors";
import { toWsUrl } from "./useBackendServerUrl";

test("voice sockets use explicit ws/wss schemes", () => {
  assert.equal(toWsUrl("https://voice.test/api") + "/v1/realtime", "wss://voice.test/api/v1/realtime");
  assert.equal(toWsUrl("http://localhost:8000"), "ws://localhost:8000");
});
test("the server's own reason is shown; a close code never is", () => {
  assert.equal(voiceDisconnectMessage({ code: 1013, reason: "Voice admission paused." }), "Voice call disconnected: Voice admission paused.");
  for (const code of [1000, 1006, 1011]) {
    const message = voiceDisconnectMessage({ code, reason: "" });
    assert.match(message, /Try calling again\.$/);
    assert.doesNotMatch(message, /\d/);
  }
});
test("microphone rejection keeps its actual error", () => {
  assert.match(voiceStartupMessage(new DOMException("Permission denied", "NotAllowedError")), /Could not start voice call: Permission denied/);
});
test("being offline is said plainly, without the browser's wording", () => {
  assert.equal(voiceStartupMessage(new TypeError("Importing a module script failed.")),
    "Couldn't start the call. Check your connection and try again.");
});
