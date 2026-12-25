import assert from "node:assert/strict";
import test from "node:test";
import { answersFromText, type AskQuestion } from "./questionSchema";

const questions: AskQuestion[] = [
  { question: "Build it?", header: "Build", options: [{ label: "Yes" }, { label: "Yes, build it" }, { label: "No" }], multiSelect: false },
  { question: "Which days?", header: "Days", options: [{ label: "Mon" }, { label: "Tue" }], multiSelect: true },
];
const picks = (text: string | null) => answersFromText(questions, text)?.map((a) => [a.selected, a.other]);

test("reads the tool result, preferring the longest matching option", () => {
  assert.deepEqual(
    picks('Your questions have been answered: "Build it?"="Yes, build it, make it "native"", "Which days?"="Mon, Tue". You can now continue.'),
    [[["Yes, build it"], 'make it "native"'], [["Mon", "Tue"], undefined]],
  );
  assert.deepEqual(picks('The user answered: "Build it?"="No"; "Which days?"="Tue"'), [[["No"], undefined], [["Tue"], undefined]]);
});

test("reads the continuation text", () => {
  assert.deepEqual(picks("Build: No; Days: Mon, not Tue"), [[["No"], undefined], [["Mon"], "not Tue"]]);
});

test("a question left blank stays blank, and other text is no answer", () => {
  assert.deepEqual(picks("Days: Tue"), [[[], undefined], [["Tue"], undefined]]);
  assert.equal(picks("[Question dismissed by user.]"), undefined);
  assert.equal(picks(null), undefined);
});
