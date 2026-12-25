import assert from "node:assert/strict";
import test from "node:test";
import { closedWhileOpen, rememberAsked } from "./askedQuestions";

const ask = (toolUseId: string, receivedAt: number) => ({ toolUseId, toolName: "AskUserQuestion", arguments: null, turnId: null, sessionKey: null, receivedAt });
const done = (toolUseId: string, status: string) => ({ toolUseId, turnId: null, status, arguments: null, answer: null });

test("a question answered while Relay is open keeps its record", () => {
  const asked = rememberAsked({}, { helper: { a: ask("a", 1) } });
  assert.deepEqual(closedWhileOpen(asked, { helper: { a: ask("a", 1) } }, { helper: { a: done("a", "answered") } }), []);
  const closed = closedWhileOpen(asked, {}, { helper: { a: done("a", "answered"), old: done("old", "answered") } });
  assert.deepEqual(closed.map((c) => [c.botId, c.question.toolUseId]), [["helper", "a"]]);
});

test("only the newest question per bot is remembered", () => {
  const first = rememberAsked({}, { helper: { a: ask("a", 1) } });
  assert.equal(rememberAsked(first, { helper: { a: ask("a", 1) } }), first);
  const second = rememberAsked(first, { helper: { b: ask("b", 2) } });
  assert.deepEqual(closedWhileOpen(second, {}, { helper: { a: done("a", "answered"), b: done("b", "skipped") } }).map((c) => c.question.toolUseId), ["b"]);
});

test("an expired question leaves no record", () => {
  const asked = rememberAsked({}, { helper: { a: ask("a", 1) } });
  assert.deepEqual(closedWhileOpen(asked, {}, { helper: { a: done("a", "abandoned") } }), []);
});
