import assert from "node:assert/strict";
import { test } from "node:test";
import { triggerNameOptions, whatItPlays } from "./AnimationTriggersAdmin";

// TASK-3983: a trigger is chosen from names that play something.
test("offers clips, gestures and saved animations once, minus the ones taken", () => {
  const names = triggerNameOptions(["Head Nod Yes", "Weight Shift"], ["Bow"], ["Weight Shift", "Wave"], "Weight Shift").map((o) => o.value);
  assert.deepEqual(names, ["Agree", "Disagree", "Question", "List", "Emphasis", "Think", "Bow", "Head Nod Yes", "Weight Shift"]);
});

test("a name nothing installed has stays the trigger's own, and says so", () => {
  const [own, ...rest] = triggerNameOptions([], [], ["Old Clip"], "Old Clip");
  assert.deepEqual([own.value, own.description], ["Old Clip", "Not an installed animation. Plays nothing on VRM avatars"]);
  assert.equal(rest.length, 7);
});

test("says what a name plays", () => {
  assert.equal(whatItPlays("Head Nod Yes", []), "Plays Agree on VRM avatars");
  assert.equal(whatItPlays("Relieved Sigh", []), "Plays nothing on VRM avatars");
  assert.equal(whatItPlays("Relieved Sigh", ["Relieved Sigh"]), "Plays your saved animation on VRM avatars");
});
