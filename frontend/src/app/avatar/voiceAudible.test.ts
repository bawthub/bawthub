import assert from "node:assert/strict";
import { test } from "node:test";
import { voiceAudible } from "./useLipSync";

test("with an analyser, a stale speaking flag in silence is not talking", () => {
  assert.equal(voiceAudible(true, 10, -99, true), false);
  assert.equal(voiceAudible(true, 10, 7.5, true), false); // stopped 2.5 s ago
});

test("with an analyser, a short phrase pause stays talking", () => {
  assert.equal(voiceAudible(true, 10, 9.3, true), true); // 0.7 s pause
  assert.equal(voiceAudible(true, 10, 9.3, false), true);
});

test("the gap between voice-reply sentences stays talking while the player is speaking", () => {
  assert.equal(voiceAudible(true, 10, 8.5, true), true); // 1.5 s chunk gap
  assert.equal(voiceAudible(true, 10, 8.5, false), false); // reply over
  assert.equal(voiceAudible(false, 10, 8.5, false), true); // flag dropped between chunks
});

test("without an analyser the speaking flag decides, held over chunk gaps", () => {
  assert.equal(voiceAudible(false, 10, -99, true), true);
  assert.equal(voiceAudible(false, 10, 7.5, false), false);
});
