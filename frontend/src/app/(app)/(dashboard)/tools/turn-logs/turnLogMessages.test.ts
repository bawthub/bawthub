import assert from "node:assert/strict";
import test from "node:test";
import { decodeLogText, messagePreview, requestMessages, turnListPreview } from "./turnLogMessages";

test("only logged summaries get a period and a header-free preview", () => {
  const content = "[Previous conversation, Monday]\nFirst line\n  second line";
  const timestamp = new Date(2026, 11, 17, 12).getTime() / 1000;
  const [summary, user, answer, legacy] = requestMessages({ messages: [
    { role: "user", kind: "summary", content, timestamp, summary_start: timestamp - 172800 },
    { role: "user", content, timestamp },
    { role: "assistant", content: "reply", timestamp },
    { role: "user", content, timestamp: 0 },
  ] });
  assert.equal(summary.role, "summary");
  assert.match(summary.date!, /15.*17/);
  assert.equal(summary.content, content);
  assert.equal(messagePreview(summary), "First line second line");
  assert.equal(user.role, "user");
  assert.match(messagePreview(user), /^\[Previous conversation/);
  assert.match(user.date!, /17/);
  assert.equal(answer.date, user.date);
  assert.equal(legacy.date, undefined);
});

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
