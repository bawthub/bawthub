import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { DictatedText, EDIT_PAUSE_MS } from "./dictatedText";
import { FakeField } from "./fakeField.testing";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());
const pause = () => mock.timers.tick(EDIT_PAUSE_MS);

function dictation(draft = "", caret = draft.length) {
  const field = new FakeField(draft);
  field.setSelectionRange(caret, caret);
  return { field, text: new DictatedText(field.asField) };
}
const TWO = "First one. Second one.";

for (const [what, cut, left] of [
  ["the first sentence", "First one. ", "Second one. Third one."],
  ["the last sentence", " Second one.", "First one. Third one."],
  ["everything", TWO, "Third one."],
  ["the middle", "one. Second ", "First one. Third one."],
]) {
  test(`deleting ${what} while dictating is final`, () => {
    const { field, text } = dictation();
    for (const word of TWO.split(" ")) text.words(word);
    field.edit(cut);
    pause();
    text.words("Third");
    text.words("one.");
    assert.equal(field.value, left);
    text.reword("First one, second one, third one.");
    text.finish();
    assert.equal(field.value, left, "the final wording can't bring it back");
  });
}

test("words heard during a held backspace wait for it, then land once", () => {
  const { field, text } = dictation();
  text.words("Delete all of this.");
  while (field.value) {
    field.backspace();
    if (field.value.length === 10) text.words("New");
    if (field.value.length === 5) text.words("words");
    assert.equal("Delete all of this.".startsWith(field.value), true, field.value);
  }
  for (let i = 0; i < 40; i++) {
    mock.timers.tick(50);
    field.backspace();
  }
  mock.timers.tick(EDIT_PAUSE_MS - 1);
  assert.equal(field.value, "", "a key still held in the empty field keeps them waiting");
  mock.timers.tick(1);
  assert.equal(field.value, "New words");
  text.words("here.");
  assert.equal(field.value, "New words here.");
});

test("ending the dictation writes the waiting words at once", () => {
  const { field, text } = dictation();
  text.words("Old.");
  field.edit("Old.");
  text.words("New.");
  text.reword("Old. New.");
  text.finish();
  assert.equal(field.value, "New.");
  pause();
  assert.equal(field.value, "New.");
});

test("the user's caret and selection stay put as words arrive", () => {
  const { field, text } = dictation();
  text.words("one two three");
  field.setSelectionRange(3, 3);
  text.words("four");
  assert.deepEqual([field.selectionStart, field.selectionEnd], [3, 3]);
  field.setSelectionRange(0, field.value.length);
  text.words("five");
  assert.equal(field.value.slice(field.selectionStart, field.selectionEnd), "one two three four");
  field.setSelectionRange(field.value.length, field.value.length);
  text.words("six");
  assert.equal(field.selectionEnd, field.value.length, "a caret at the end follows the words");
});

test("typing among the words keeps the dictation where it had got to", () => {
  const { field, text } = dictation("Hello there", 5);
  text.words("big");
  assert.equal(field.value, "Hello big there");
  field.type(", old");
  pause();
  text.words("friend");
  assert.equal(field.value, "Hello big, old friend there");
  field.edit("Hello", "Hi");
  pause();
  text.words("over");
  assert.equal(field.value, "Hi big, old friend over there");
});

test("a draft swapped in without typing gets only new words", () => {
  const { field, text } = dictation();
  text.words("hello there");
  field.value = "";
  text.words("next one");
  assert.equal(field.value, "next one");
  field.value = "Another draft";
  text.words("more");
  text.reword("Hello there next one more.");
  assert.equal(field.value, "Another draft more");
});

test("the final wording replaces only the dictated words", () => {
  const { field, text } = dictation("Hi there", 2);
  text.words("um");
  text.words("you");
  text.reword("you!");
  assert.equal(field.value, "Hi you! there");
  text.words("Now");
  text.reword("you, now!");
  assert.equal(field.value, "Hi you, now! there");
  assert.equal(text.untouched, true);
});

test("a deleted guess doesn't come back as heard words", () => {
  const { field, text } = dictation();
  text.guess("turn off the");
  field.edit("turn off the");
  text.guess("turn off the light");
  pause();
  assert.equal(field.value, "light");
  text.guess("");
  text.words("turn");
  text.words("off the");
  text.words("light.");
  assert.equal(field.value, "light.");
  text.guess("and");
  assert.equal(field.value, "light. and", "the next guess is all new");
});

test("an edit before the guess leaves the guess replaceable", () => {
  const { field, text } = dictation();
  text.words("one two");
  text.guess("free");
  field.edit("one ");
  pause();
  text.words("three");
  assert.equal(field.value, "two three");
});

for (const [guess, ...heard] of [["ice cream", "icecream"], ["icecream", "ice", "cream"], ["their", "there"], ["one two", "one", "two"]]) {
  test(`a deleted guess "${guess}" heard as "${heard.join(" ")}" takes no new word with it`, () => {
    const { field, text } = dictation();
    text.guess(guess);
    field.edit(guess);
    text.guess("");
    for (const word of [...heard, "please"]) text.words(word);
    text.finish();
    assert.equal(field.value, "please");
  });
}

test("a new word that only resembles the deleted guess is kept", () => {
  const { field, text } = dictation();
  text.guess("ice cream");
  field.edit("ice cream");
  text.guess("");
  text.words("ice");
  text.words("car");
  text.finish();
  assert.equal(field.value, "car");
});
