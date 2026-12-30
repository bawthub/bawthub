import assert from "node:assert/strict";
import test from "node:test";
import { useVoiceCallControls } from "../../voiceCallControls";
import { alignSpokenWord, pickSpokenBubble, SPOKEN_HOLD_MS, whenCallQuiet } from "./callSpokenWord";

test("a call's last word goes dark once the voice has stopped, not in a gap between words", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const speaking = (botSpeaking: boolean) => useVoiceCallControls.setState({ botSpeaking });
  speaking(true);
  let dark = 0;
  const stop = whenCallQuiet(() => { dark++; });
  t.mock.timers.tick(10_000);
  speaking(false);
  t.mock.timers.tick(SPOKEN_HOLD_MS - 1);
  speaking(true);
  t.mock.timers.tick(10_000);
  assert.equal(dark, 0);
  speaking(false);
  // Other changes to the call don't start the wait again.
  t.mock.timers.tick(SPOKEN_HOLD_MS - 1);
  useVoiceCallControls.setState({ liveUserText: "um" });
  t.mock.timers.tick(1);
  assert.equal(dark, 1);
  stop();
  const next = whenCallQuiet(() => { dark++; });
  next();
  t.mock.timers.tick(10_000);
  assert.equal(dark, 1, "the next word cancels it");
  useVoiceCallControls.setState({ liveUserText: "" });
});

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

test("lights the bubble being spoken, not a newer one below it (TASK-3473)", () => {
  const spoken = words("He wasn't wrong to think he had tools. Nova added");
  const first = words("He wasn't wrong to think he had tools. Nova added those connections.").map((text) => ({ text }));
  const newer = words("Avatar model files now have version history.").map((text) => ({ text }));
  const picked = pickSpokenBubble(spoken, [first, newer]);
  assert.equal(picked?.words, first);
  assert.equal(picked?.at, 9);
  assert.equal(pickSpokenBubble(words("Avatar model files"), [first, newer])?.words, newer);
  assert.equal(pickSpokenBubble(words("nothing here"), [first, newer]), null);
});

const FIRST = "Caid is free, and he has this file open from TASK-4088.";
const SECOND = "Caid is fixing how mockups show on your phone. Right now, on a mockup with lots of buttons like \"Setup in 3 steps\", the description and buttons fill almost half the screen before the mockup starts. Buttons: they'll sit on one row that you swipe sideways. Description: it'll shrink to two lines, with \"Read all\" to open the rest. Nothing changes on desktop. Nyx will review it on dev before I close the card.";

/** Lit [bubble, word] after each spoken word, as the call page runs it. */
function follow(spoken: string[], bubbles: string[]) {
  const texts = bubbles.map((b) => words(b).map((text) => ({ text })));
  let sticky = -1;
  return spoken.map((_, n) => {
    const picked = pickSpokenBubble(spoken.slice(0, n + 1), texts, sticky);
    sticky = picked?.index ?? -1;
    return picked && [picked.index, picked.at];
  });
}

test("the light moves on when a reply continues in a second bubble (TASK-4105)", () => {
  const n = words(FIRST).length;
  // The newer reply below comes from another bot and is never spoken here.
  const lit = follow(words(`${FIRST} ${SECOND}`), [FIRST, SECOND, "Avatar model files now have version history on the settings page."]);
  words(FIRST).forEach((_, i) => { if (i > 1) assert.deepEqual(lit[i], [0, i]); });
  words(SECOND).forEach((_, i) => assert.deepEqual(lit[n + i], [1, i]));
});

test("bubbles with the same opening light in turn (TASK-4105)", () => {
  const a = "Here is what I found about the logs today.", b = "Here is what I found about the build this morning.";
  const lit = follow(words(`${a} ${b}`), [a, b]);
  assert.deepEqual(lit[words(a).length - 1], [0, 8]);
  words(b).forEach((_, i) => assert.deepEqual(lit[words(a).length + i], [1, i]));
});

test("the first word after the bot worked is lit in the bubble it goes on in (TASK-4196)", () => {
  const a = "Foxes adapt well to life near people.", b = "Owls fly almost silently.";
  const lit = follow(words(`${a} ${b}`), [a, b]);
  words(b).forEach((_, i) => assert.deepEqual(lit[words(a).length + i], [1, i]));
  // A word that is only somewhere inside a later bubble moves nothing.
  assert.deepEqual(follow(words(`${a} fly`), [a, b]).at(-1), [0, words(a).length - 1]);
});

test("a skipped span in the second bubble doesn't send the light back (TASK-4105)", () => {
  const b = "Now the fix. (a long aside the speech left out entirely, ten words or more) Then the real point lands now.";
  const lit = follow(words(`${FIRST} Now the fix. Then the real point lands`), [FIRST, b]);
  assert.deepEqual(lit.at(-1), [1, words(b).indexOf("lands")]);
  assert.ok(lit.slice(words(FIRST).length + 1).every((l) => l?.[0] === 1));
});

test("a newer reply with the same opening doesn't take the light (TASK-3473 review)", () => {
  const older = words("Here is what I found about the logs today.").map((text) => ({ text }));
  const newer = words("Here is what I found about the build.").map((text) => ({ text }));
  const spoken = words("Here is what I found");
  assert.equal(pickSpokenBubble(spoken, [older], -1)?.index, 0);
  assert.equal(pickSpokenBubble(spoken, [older, newer], 0)?.index, 0);
  assert.equal(pickSpokenBubble(words("Here is what I found about the logs"), [older, newer], 0)?.index, 0);
  assert.equal(pickSpokenBubble(spoken, [older, newer], -1)?.index, 1);
});
