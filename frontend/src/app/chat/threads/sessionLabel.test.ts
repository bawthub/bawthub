import assert from "node:assert/strict";
import test from "node:test";
import {
  firstMessageLine,
  givenSessionTitle,
  initiatorLabel,
  parseInitiator,
  sessionLabel,
} from "./sessionLabel";

const LONG = `${"word ".repeat(80)}needle-past-the-cut`;

test("a given name wins and is never cut", () => {
  const name = "Renamed ".repeat(40).trim();
  assert.equal(sessionLabel({ title: name, titleSource: "user", firstMessageText: "hello" }), name);
  assert.equal(sessionLabel({ title: "Nightly digest", titleSource: "automation", firstMessageText: "run" }), "Nightly digest");
});

test("a stored auto copy is ignored in favour of the full first message", () => {
  assert.equal(givenSessionTitle("first sixty chars…", "auto"), "");
  const label = sessionLabel({ title: LONG.slice(0, 60), titleSource: "auto", firstMessageText: LONG });
  assert.equal(label, LONG.replace(/\s+/g, " ").trim());
  assert.ok(label.endsWith("needle-past-the-cut"));
});

test("legacy rows without a source keep their stored name", () => {
  assert.equal(sessionLabel({ title: "Old name", titleSource: null, firstMessageText: "x" }), "Old name");
});

test("the first non-empty line labels the session", () => {
  assert.equal(firstMessageLine("\n\n  Fix the build  \nmore detail"), "Fix the build");
  assert.equal(firstMessageLine("   "), "");
  assert.equal(firstMessageLine(null), "");
});

test("bot delivery envelope is dropped only for the matching initiator", () => {
  const text = "Message from bot 'gavel': TASK-1 queued";
  assert.equal(firstMessageLine(text, { kind: "bot", id: "gavel" }), "TASK-1 queued");
  assert.equal(firstMessageLine(text, { kind: "bot", id: "rook" }), text);
  assert.equal(firstMessageLine(text, { kind: "user", id: "gavel" }), text);
  assert.equal(firstMessageLine("Message from bot 'a.b': hi", { kind: "bot", id: "a.b" }), "hi");
});

test("no name and no first message falls back to the start date", () => {
  assert.match(sessionLabel({ startedAt: "2026-01-02T12:00:00Z" }), /^Conversation from /);
  assert.equal(sessionLabel({ startedAt: "nope" }), "Untitled conversation");
});

test("initiator parsing and labels", () => {
  assert.deepEqual(parseInitiator({ kind: "schedule", id: "s1" }), { kind: "schedule", id: "s1" });
  assert.equal(parseInitiator({ kind: "robot" }), null);
  assert.equal(parseInitiator("bot"), null);
  assert.equal(initiatorLabel({ kind: "bot", id: "gavel" }), "from gavel");
  assert.equal(initiatorLabel({ kind: "schedule", id: "s1" }), "scheduled");
  assert.equal(initiatorLabel({ kind: "user", id: "operator" }), null);
  assert.equal(initiatorLabel(null), null);
});
