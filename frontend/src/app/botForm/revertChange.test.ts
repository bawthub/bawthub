import assert from "node:assert/strict";
import test from "node:test";
import { revertChange } from "./revertChange";

const BEFORE = "You look after a garden.\n\nAnswer in short sentences, and say when you are guessing.\n\nBe kind.";
const AFTER = "You look after a garden.\n\nAnswer in short sentences, and always ask before you guess.\n\nBe kind.";

test("an untouched change goes back exactly", () => {
  assert.equal(revertChange(AFTER, BEFORE, AFTER), BEFORE);
});

test("words typed elsewhere since are kept", () => {
  const typed = `Your name is Fern. ${AFTER}\n\nNever suggest weedkiller.`;
  assert.equal(revertChange(typed, BEFORE, AFTER), `Your name is Fern. ${BEFORE}\n\nNever suggest weedkiller.`);
});

test("typing inside the changed words can't be separated", () => {
  assert.equal(revertChange(AFTER.replace("always ask", "politely ask"), BEFORE, AFTER), null);
});
