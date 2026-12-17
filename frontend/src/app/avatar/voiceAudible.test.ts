import assert from "node:assert/strict";
import { test } from "node:test";
import { voiceAudible } from "./useLipSync";

test("with an analyser, a stale speaking flag in silence is not talking", () => {
  assert.equal(voiceAudible(true, 10, -99, true), false);
  assert.equal(voiceAudible(true, 10, 8.5, true), false); // stopped 1.5 s ago
});

test("with an analyser, a short phrase pause stays talking", () => {
  assert.equal(voiceAudible(true, 10, 9.3, true), true); // 0.7 s pause
  assert.equal(voiceAudible(true, 10, 9.3, false), true);
});

test("without an analyser the speaking flag decides", () => {
  assert.equal(voiceAudible(false, 10, -99, true), true);
  assert.equal(voiceAudible(false, 10, 9.9, false), false);
});
