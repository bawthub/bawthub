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

test("catches up after the speech skips a long span of the bubble (TASK-3063)", () => {
  const bubble = words("Intro line here. (a long aside the speech left out entirely, ten words or more) Then the real point lands now.");
  assert.equal(alignSpokenWord(words("Intro line here. Then the real point"), bubble), bubble.indexOf("point"));
});

test("recovers from an early false match on a common word (TASK-3063)", () => {
  const bubble = words("It said the thing. Seven forty two in the evening was when the retry happened again.");
  const spoken = words("It said the thing. 7:40 2 in the evening was when the retry happened");
  assert.equal(alignSpokenWord(spoken, bubble), bubble.indexOf("happened"));
});
