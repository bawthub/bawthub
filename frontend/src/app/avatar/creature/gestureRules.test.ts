import assert from "node:assert/strict";
import { test } from "node:test";
import { GESTURE_NAMES, gestureFor, gestureCues } from "./gestureRules";
import { motionPathFor } from "./motionData";

test("tags a greeting, a question, a list and agreement at their first word", () => {
  const reply = "Hi there! Want the short version?\n- first thing\n- second thing\nYes, that covers it.";
  assert.deepEqual(gestureCues(reply, true), [
    { word: 0, tag: "wave" },
    { word: 2, tag: "question" },
    { word: 6, tag: "list" },
    { word: 8, tag: "list" },
    { word: 10, tag: "agree" },
  ]);
});

test("waits for a streaming sentence to finish before tagging it", () => {
  assert.deepEqual(gestureCues("Is it ready", false), []);
  assert.deepEqual(gestureCues("Is it ready?", false), [{ word: 0, tag: "question" }]);
  assert.deepEqual(gestureCues("Is it ready", true), []);
});

test("keeps earlier cues stable as the reply grows", () => {
  const a = gestureCues("Hello. I don't think so. Hm", false);
  const b = gestureCues("Hello. I don't think so. Hmm, maybe later.", false);
  assert.deepEqual(b.slice(0, a.length), a);
  assert.deepEqual(a, [{ word: 0, tag: "wave" }, { word: 1, tag: "no" }]);
});

test("only waves on the opening sentence", () => {
  assert.deepEqual(gestureCues("Sure. Hello again.", true), [{ word: 0, tag: "agree" }]);
});

test("a model's motion file sits beside it", () => {
  assert.equal(motionPathFor("/models/BawtHubMaleV2.vrm"), "/models/motion/BawtHubMaleV2.json");
  assert.equal(motionPathFor("/models/sub/Fox.VRM"), "/models/sub/motion/Fox.json");
  assert.equal(motionPathFor("/models/Thing.glb"), null);
});

test("a trigger's name plays the gesture it says (TASK-3983)", () => {
  for (const [tag, name] of Object.entries(GESTURE_NAMES)) assert.equal(gestureFor(name), tag);
  assert.equal(gestureFor("Strongly Disagree"), "no");
  const clips = {
    "Head Nod Yes": "agree", "Hard Head Nod": "agree", "Acknowledging": "agree", "Shaking Head No": "no", "Thoughtful Head Shake": "no",
    "Annoyed Head Shake": "no", "Angry Gesture": "no", "Dismissing Gesture": "no", "Happy Hand Gesture": "emphasis", "Being Cocky": "emphasis",
    "Look Away Gesture": "emphasis", "Relieved Sigh": null, "Weight Shift": null,
  };
  for (const [name, tag] of Object.entries(clips)) assert.equal(gestureFor(name), tag, name);
});
