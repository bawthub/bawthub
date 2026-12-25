import assert from "node:assert/strict";
import test from "node:test";
import { MAX_KEYWORD_CHARS, takeEndKeyword, usableKeyword } from "./spokenKeyword";

test("the phrase counts only on its own or as the last sentence, and is left out", () => {
  assert.deepEqual(takeEndKeyword("Is that all? Send it"), { text: "Is that all?", matched: true });
  assert.deepEqual(takeEndKeyword("Buy milk. Send it!"), { text: "Buy milk.", matched: true });
  assert.deepEqual(takeEndKeyword("Send it"), { text: "", matched: true });
  assert.deepEqual(takeEndKeyword("SEND, it"), { text: "", matched: true });
});

test("a sentence that ends in the phrase is an instruction for the bot", () => {
  for (const text of ["Draft the email to Scout and send it", "If the tests pass, send it.", "and eggs send it"]) {
    assert.deepEqual(takeEndKeyword(text), { text, matched: false }, text);
  }
});

test("the words elsewhere, or split over two sentences, stay in the message", () => {
  for (const text of ["send it to Alex tomorrow", "did you send? It broke", "resend it", "send its", "please send", "it", ""]) {
    assert.deepEqual(takeEndKeyword(text), { text, matched: false }, text);
  }
});

test("another phrase works the same way; an empty one never matches", () => {
  assert.deepEqual(takeEndKeyword("Call the shop. Over and out", "Over and out"), { text: "Call the shop.", matched: true });
  assert.deepEqual(takeEndKeyword("hello", " "), { text: "hello", matched: false });
});

test("TASK-4094: a saved phrase is trimmed and capped; one with nothing to say is refused", () => {
  assert.equal(usableKeyword("  over   and out "), "over and out");
  assert.equal(usableKeyword("x".repeat(90))?.length, MAX_KEYWORD_CHARS);
  for (const empty of ["", "  ", "?!", null, undefined]) assert.equal(usableKeyword(empty), null);
});
