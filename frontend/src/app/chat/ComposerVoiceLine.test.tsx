import assert from "node:assert/strict";
import test from "node:test";
import { VOICE_LINE_MIN, nextVoiceLineLevel, voiceLoudness } from "./ComposerVoiceLine";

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
