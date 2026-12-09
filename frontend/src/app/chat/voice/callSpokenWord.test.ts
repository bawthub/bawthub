import assert from "node:assert/strict";
import test from "node:test";
import { alignSpokenWord } from "./callSpokenWord";

const words = (s: string) => s.split(/\s+/).filter(Boolean);

test("lights the last spoken word in the bubble", () => {
  assert.equal(alignSpokenWord(words("Sure, the weather"), words("Sure, the weather today is mild.")), 2);
});

test("skips markdown and punctuation the bubble renders differently", () => {
  assert.equal(alignSpokenWord(words("It is **very** warm"), words("It is very warm — enjoy")), 3);
  assert.equal(alignSpokenWord(words("Steps - one two"), words("Steps one two")), 2);
});

test("repeated words follow the spoken order", () => {
  assert.equal(alignSpokenWord(words("yes yes no yes"), words("yes yes no yes yes")), 3);
});

test("returns -1 when nothing matches", () => {
  assert.equal(alignSpokenWord(words("hello"), words("goodbye world")), -1);
  assert.equal(alignSpokenWord([], words("a b")), -1);
});
