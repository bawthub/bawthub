import assert from "node:assert/strict";
import test from "node:test";
import { applyDictated, replaceDictated, type DictatedSpan } from "./useNativeDictation";

function fakeField(value: string) {
  const field = {
    value,
    selectionEnd: value.length as number | null,
    events: 0,
    setRangeText(text: string, start: number, end: number) {
      field.value = field.value.slice(0, start) + text + field.value.slice(end);
    },
    dispatchEvent() {
      field.events += 1;
      return true;
    },
  };
  return field;
}

test("live dictation is replaced as the recognizer revises it", () => {
  const field = fakeField("Hello there");
  const asField = field as unknown as HTMLTextAreaElement;
  let length = replaceDictated(asField, 5, 0, "big");
  assert.equal(field.value, "Hello big there");
  length = replaceDictated(asField, 5, length, "big wide");
  assert.equal(field.value, "Hello big wide there");
  length = replaceDictated(asField, 5, length, "");
  assert.equal(field.value, "Hello there");
  assert.equal(length, 0);
  assert.equal(field.events, 3);
});

test("dictation at the start of an empty field gets no leading space", () => {
  const field = fakeField("");
  replaceDictated(field as unknown as HTMLTextAreaElement, 0, 0, "hi");
  assert.equal(field.value, "hi");
});

test("words already sent or deleted don't come back as dictation continues", () => {
  const field = fakeField("");
  const asField = field as unknown as HTMLTextAreaElement;
  const span: DictatedSpan = { start: 0, length: 0, piece: "", consumedWords: 0 };
  applyDictated(asField, span, "hello there", "");
  assert.equal(field.value, "hello there");
  // The message is sent: the composer clears while the recognizer keeps its running text.
  field.value = "";
  field.selectionEnd = 0;
  applyDictated(asField, span, "hello there", "hello there");
  assert.equal(field.value, "");
  applyDictated(asField, span, "hello there next one", "hello there");
  assert.equal(field.value, "next one");
  // Deleting it by hand consumes it too.
  field.value = "";
  field.selectionEnd = 0;
  applyDictated(asField, span, "hello there next one", "hello there next one");
  assert.equal(field.value, "");
});

test("revisions of the live words still replace them in place", () => {
  const field = fakeField("Hi ");
  const asField = field as unknown as HTMLTextAreaElement;
  const span: DictatedSpan = { start: 3, length: 0, piece: "", consumedWords: 0 };
  applyDictated(asField, span, "sustained", "");
  applyDictated(asField, span, "assistant", "sustained");
  assert.equal(field.value, "Hi assistant");
});
