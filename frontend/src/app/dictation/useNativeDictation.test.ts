import assert from "node:assert/strict";
import test from "node:test";
import { replaceDictated } from "./useNativeDictation";

function fakeField(value: string) {
  const field = {
    value,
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
