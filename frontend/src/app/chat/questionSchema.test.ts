import { test } from "node:test";
import assert from "node:assert/strict";
import { matchSpokenOption, spokenAnswerTarget, type AskQuestion } from "./questionSchema";

const ship: AskQuestion[] = [{
  question: "Ship it now?",
  options: [{ label: "Yes, ship it" }, { label: "No, wait" }, { label: "Ask again later" }],
}];

test("a spoken label, number or unique first word picks the option", () => {
  assert.equal(matchSpokenOption("Yes, ship it.", ship), "Yes, ship it");
  assert.equal(matchSpokenOption("yes", ship), "Yes, ship it");
  assert.equal(matchSpokenOption("No.", ship), "No, wait");
  assert.equal(matchSpokenOption("two", ship), "No, wait");
  assert.equal(matchSpokenOption("Option 3", ship), "Ask again later");
  assert.equal(matchSpokenOption("the second one", ship), "No, wait");
  assert.equal(matchSpokenOption("3", ship), "Ask again later");
});

test("anything else stays an ordinary message", () => {
  assert.equal(matchSpokenOption("yes but first fix the tests", ship), null);
  assert.equal(matchSpokenOption("four", ship), null);
  assert.equal(matchSpokenOption("", ship), null);
  assert.equal(matchSpokenOption("yes", [{ ...ship[0], multiSelect: true }]), null);
  assert.equal(matchSpokenOption("yes", [ship[0], ship[0]]), null);
  const twoYes: AskQuestion[] = [{ question: "?", options: [{ label: "Yes now" }, { label: "Yes later" }] }];
  assert.equal(matchSpokenOption("yes", twoYes), null);
});

test("the oldest open question is the one answered", () => {
  const bucket = {
    b: { arguments: { questions: [{ question: "Later?", options: [{ label: "Sure" }] }] }, receivedAt: 2 },
    a: { arguments: { questions: [{ question: "First?", header: "First", options: [{ label: "Sure" }] }] }, receivedAt: 1 },
  };
  const hit = spokenAnswerTarget(bucket, "sure");
  assert.equal(hit?.row, bucket.a);
  assert.equal(hit?.questionKey, "First");
  assert.equal(spokenAnswerTarget(undefined, "sure"), null);
});
