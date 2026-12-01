import assert from "node:assert/strict";
import test from "node:test";

import { joinWord } from "./dictationText";

test("first word in an empty field gets no leading space", () => {
  assert.equal(joinWord("", "hello"), "hello");
});

test("words after text are space-separated", () => {
  assert.equal(joinWord("o", "world"), " world");
});

test("no double space after existing whitespace or an opening bracket", () => {
  assert.equal(joinWord(" ", "world"), "world");
  assert.equal(joinWord("\n", "world"), "world");
  assert.equal(joinWord("(", "aside"), "aside");
});

test("closing punctuation attaches to the previous word", () => {
  assert.equal(joinWord("g", "."), ".");
  assert.equal(joinWord("s", ","), ",");
});

test("attached punctuation and stray whitespace are preserved/trimmed", () => {
  assert.equal(joinWord("y", " dog. "), " dog.");
  assert.equal(joinWord("y", "   "), "");
});
