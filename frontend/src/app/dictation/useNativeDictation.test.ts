import assert from "node:assert/strict";
import test from "node:test";
import { applyDictated, replaceDictated, type DictatedSpan, type Heard } from "./useNativeDictation";

const old = (text: string): Heard => ({ phrases: [], partial: text });
const span0 = (start = 0): DictatedSpan => ({ start, length: 0, piece: "", used: { phrase: 0, words: 0 } });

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
  const span = span0();
  applyDictated(asField, span, old("hello there"), old(""));
  assert.equal(field.value, "hello there");
  // The message is sent: the composer clears while the recognizer keeps its running text.
  field.value = "";
  field.selectionEnd = 0;
  applyDictated(asField, span, old("hello there"), old("hello there"));
  assert.equal(field.value, "");
  applyDictated(asField, span, old("hello there next one"), old("hello there"));
  assert.equal(field.value, "next one");
  // Deleting it by hand consumes it too.
  field.value = "";
  field.selectionEnd = 0;
  applyDictated(asField, span, old("hello there next one"), old("hello there next one"));
  assert.equal(field.value, "");
});

test("revisions of the live words still replace them in place", () => {
  const field = fakeField("Hi ");
  const asField = field as unknown as HTMLTextAreaElement;
  const span = span0(3);
  applyDictated(asField, span, old("sustained"), old(""));
  applyDictated(asField, span, old("assistant"), old("sustained"));
  assert.equal(field.value, "Hi assistant");
});

test("phrases: a sent message's words never come back, even when the phrase is revised", () => {
  const field = fakeField("");
  const asField = field as unknown as HTMLTextAreaElement;
  const span = span0();
  let last: Heard = { phrases: [], partial: "" };
  const hear = (now: Heard) => { applyDictated(asField, span, now, last); last = now; };
  hear({ phrases: [], partial: "this was a lazy re size" });
  hear({ phrases: ["this was a lazy resize"], partial: "" });
  hear({ phrases: ["this was a lazy resize"], partial: "grow it" });
  assert.equal(field.value, "this was a lazy resize grow it");
  // Sent mid-phrase: the composer clears.
  field.value = "";
  field.selectionEnd = 0;
  hear({ phrases: ["this was a lazy resize"], partial: "grow it vertically" });
  assert.equal(field.value, "vertically");
  hear({ phrases: ["this was a lazy resize", "grow it vertically"], partial: "" });
  assert.equal(field.value, "vertically");
  hear({ phrases: ["this was a lazy resize", "grow it vertically"], partial: "and more" });
  assert.equal(field.value, "vertically and more");
});

test("cleared during dictation: the stop's final (last partial committed as a phrase) adds nothing back", () => {
  const field = fakeField("");
  const asField = field as unknown as HTMLTextAreaElement;
  const span = span0();
  let last: Heard = { phrases: [], partial: "" };
  const hear = (now: Heard) => { applyDictated(asField, span, now, last); last = now; };
  hear({ phrases: ["first phrase"], partial: "quietly under the moon" });
  assert.equal(field.value, "first phrase quietly under the moon");
  field.value = "";
  field.selectionEnd = 0;
  hear({ phrases: ["first phrase", "quietly under the moon"], partial: "" });
  assert.equal(field.value, "");
});
