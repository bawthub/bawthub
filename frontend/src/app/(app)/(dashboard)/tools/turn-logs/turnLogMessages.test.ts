import assert from "node:assert/strict";
import test from "node:test";
import {
  contextBlocks, decodeLogText, messagePreview, requestMessages, turnContextSections, turnListPreview, turnPrompt, turnState,
} from "./turnLogMessages";

test("the prompt is what the user typed, not the request flattened around it", () => {
  const sent = (content: unknown) => requestMessages({ messages: [{ role: "system", content: "Rules" }, { role: "user", content }] });
  assert.equal(turnPrompt("hello", sent("[from the app]\nhello")), "hello");
  assert.equal(turnPrompt(JSON.stringify("Rules\n\nhello"), sent("hello")), "hello");
  assert.equal(turnPrompt("Rules\n\nhello", sent("hello")), "hello");
  assert.equal(turnPrompt(undefined, sent([{ type: "text", text: "look" }, { type: "image_url", image_url: {} }])), "look");
  assert.equal(turnPrompt(JSON.stringify("hello"), []), "hello");
  assert.equal(turnPrompt(undefined, []), "");
});

test("the context note splits into titled sections and keeps every line", () => {
  const header = "[Context for this turn, not from the user]\n";
  assert.deepEqual(turnContextSections(`${header}It is a new conversation.

## Time since your last conversation
18 minutes.

THINGS YOU REMEMBER WITH THEM:
- The lemon is on the balcony.


- The kitchen faces south.

Use Fahrenheit.

## House rules
Be brief.`), [
    { title: "Note", body: "It is a new conversation." },
    { title: "Last conversation", body: "18 minutes." },
    { title: "Memories", body: "- The lemon is on the balcony.\n\n\n- The kitchen faces south." },
    { title: "Tips", body: "Use Fahrenheit." },
    { title: "House rules", body: "Be brief." },
  ]);
  assert.deepEqual(turnContextSections(`${header}Just text.`), [{ title: "Note", body: "Just text." }]);
});

test("a section's dashed lines become a list and the rest stays as written", () => {
  assert.deepEqual(contextBlocks(`Only bring these up if they fit the moment.
- [12 Dec 2026] The lemon is on the balcony.
  It dropped two leaves.

- The kitchen faces south - mostly.

Use Fahrenheit.
Keep it short.`), [
    { text: "Only bring these up if they fit the moment." },
    { items: ["[12 Dec 2026] The lemon is on the balcony.\nIt dropped two leaves.", "The kitchen faces south - mostly."] },
    { text: "Use Fahrenheit.\nKeep it short." },
  ]);
  assert.deepEqual(contextBlocks(""), []);
});

test("a turn is running, failed or done", () => {
  assert.deepEqual(["streaming", "pending", "error", "failed", "ok", "aborted", undefined].map(turnState),
    ["running", "running", "failed", "failed", "done", "done", "done"]);
});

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

test("messages show their time to the second, and a one-day summary shows both times", () => {
  const at = (day: number, hour: number, second: number) => new Date(2026, 11, day, hour, 5, second).getTime() / 1000;
  const [first, second, sameDay, manyDays, undated] = requestMessages({ messages: [
    { role: "user", content: "a", timestamp: at(17, 9, 7) },
    { role: "assistant", content: "b", timestamp: at(17, 9, 8) },
    { role: "user", kind: "summary", content: "c", timestamp: at(17, 11, 9), summary_start: at(17, 9, 7) },
    { role: "user", kind: "summary", content: "d", timestamp: at(17, 11, 9), summary_start: at(15, 9, 7) },
    { role: "system", content: "e" },
  ] });
  assert.match(first.date!, /17.*9:05:07/);
  assert.match(second.date!, /17.*9:05:08/);
  assert.match(sameDay.date!, /17.*9:05:07.*11:05:09/);
  assert.match(manyDays.date!, /15.*17/);
  assert.doesNotMatch(manyDays.date!, /:/);
  assert.equal(undated.date, undefined);
});

test("this turn's context note is labelled in place, and only when it is right before the last message", () => {
  const note = { role: "user", content: "[Context for this turn, not from the user]\nIt is a new conversation." };
  const system = { role: "system", content: "System" };
  const last = { role: "user", content: "hello" };
  const all = requestMessages({ messages: [system, note, { role: "assistant", content: "ok" }, note, last] });
  assert.deepEqual(all.map((m) => [m.number, m.role]),
    [[1, "system"], [2, "user"], [3, "assistant"], [4, "Context for this turn"], [5, "user"]]);
  assert.deepEqual(all.map((m) => !!m.isTurnContext), [false, false, false, true, false]);
  assert.equal(all[3].content, note.content);
  assert.equal(messagePreview(all[3]), "It is a new conversation.");

  for (const messages of [[system, note], [system, note, { role: "assistant", content: "ok" }, last], [system, last]]) {
    const shown = requestMessages({ messages });
    assert.deepEqual(shown.map((m) => m.number), messages.map((_, i) => i + 1));
    assert.ok(shown.every((m) => !m.isTurnContext));
  }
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
