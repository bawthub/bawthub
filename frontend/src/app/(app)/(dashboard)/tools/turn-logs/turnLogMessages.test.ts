import assert from "node:assert/strict";
import test from "node:test";
import { decodeLogText, requestMessages, turnListPreview } from "./turnLogMessages";

test("long encoded request summaries do not pass off system messages as user prompts", () => {
  const prompt = JSON.stringify("System context: " + "s".repeat(650) + "\nUser message: hello");
  assert.equal(turnListPreview(prompt), "Open to read full request");
  assert.equal(turnListPreview(JSON.stringify("hello")), "hello");
  assert.equal(decodeLogText("plain text"), "plain text");
});

test("the full request displays separate roles and untruncated content", () => {
  const text = "full message ".repeat(1000);
  const messages = requestMessages({ messages: [
    { role: "system", content: "System instructions" },
    { role: "user", content: text },
    { role: "assistant", content: [{ type: "text", text: "answer" }] },
  ] });
  assert.deepEqual(messages.map((m) => m.role), ["system", "user", "assistant"]);
  assert.equal(messages[1].content, text);
  assert.match(messages[2].content, /answer/);
});
