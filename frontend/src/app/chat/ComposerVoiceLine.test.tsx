import assert from "node:assert/strict";
import test from "node:test";
import { VOICE_LINE_MIN, callVoiceAnalyser, nextVoiceLineLevel, voiceLoudness } from "./ComposerVoiceLine";

test("only a speaking call in its own pane and playback window supplies the line", () => {
  const output = {} as AnalyserNode;
  const call = { isInCall: true, callBot: "fern", outputAnalyserRef: { current: output } };
  assert.equal(callVoiceAnalyser("fern", true, call), output);
  assert.equal(callVoiceAnalyser("fern", false, call), null);
  assert.equal(callVoiceAnalyser("sage", true, call), null);
  assert.equal(callVoiceAnalyser("fern", true, { ...call, isInCall: false }), null);
  assert.equal(callVoiceAnalyser("fern", true, { ...call, outputAnalyserRef: { current: null } }), null);
  assert.equal(callVoiceAnalyser("fern", true, null), null);
});

test("silence reads as zero loudness and a full-scale wave as loud", () => {
  assert.equal(voiceLoudness(new Uint8Array(64).fill(128)), 0);
  assert.equal(voiceLoudness(new Uint8Array(0)), 0);
  const loud = Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 255 : 0));
  assert.equal(voiceLoudness(loud), 1);
});

test("the line grows quickly, shrinks slowly and never drops below the stub", () => {
  const up = nextVoiceLineLevel(VOICE_LINE_MIN, 1);
  const down = nextVoiceLineLevel(1, 0);
  assert.ok(up - VOICE_LINE_MIN > 1 - down, "growing moves further per frame than shrinking");
  let level = 1;
  for (let i = 0; i < 200; i++) level = nextVoiceLineLevel(level, 0);
  assert.ok(level >= VOICE_LINE_MIN && level < VOICE_LINE_MIN + 0.01, "silence settles on the stub, not zero");
  assert.ok(nextVoiceLineLevel(0.5, 5) <= 1, "never wider than the edge");
});
