import assert from "node:assert/strict";
import test from "node:test";
import { dictationSocketUrl } from "./dictationSocket";

test("a chat's dictation names its bot, user and thread", () => {
  assert.equal(
    dictationSocketUrl("https://voice.test", { botId: "my-helper", userId: "sam", sessionId: "t 1" }),
    "wss://voice.test/v1/stt/dictate?bot=my-helper&user=sam&session=t+1",
  );
  assert.equal(
    dictationSocketUrl("https://voice.test", { botId: "helper", userId: null }, "pcm16"),
    "wss://voice.test/v1/stt/dictate?format=pcm16&bot=helper",
  );
});

test("only a dictation that sends by itself asks the server to end it", () => {
  assert.equal(dictationSocketUrl("https://voice.test", undefined, undefined, true), "wss://voice.test/v1/stt/dictate?auto=1");
});

test("a field outside a chat has no context to send", () => {
  assert.equal(dictationSocketUrl("https://voice.test"), "wss://voice.test/v1/stt/dictate");
});
