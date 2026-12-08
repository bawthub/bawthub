import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// TASK-2237 regressions in the call engine and TTS preview. These live in large
// React components, so the guards pin the specific control flow.
const engine = readFileSync(new URL("./useVoiceCallEngine.ts", import.meta.url), "utf8");
const voiceCall = readFileSync(new URL("./VoiceCallContext.tsx", import.meta.url), "utf8");

test("voice health check stops at an HTTP error instead of overwriting it", () => {
  assert.match(
    engine,
    /if \(!response\.ok\) \{\s*setHealthStatus\(\{ connected: "yes_request_fail", ok: false \}\);\s*return;\s*\}/,
  );
});

test("both history loaders share one row mapper that keeps message authors", () => {
  assert.match(engine, /return normalizeHistoryPayload\(payload\)\.messages;/);
  assert.match(engine, /const messages = extractStoreMessagesFromHistoryPayload\(await response\.json\(\)\);[\s\S]*?setMessages\(bot, messages\)/);
  assert.match(engine, /setMessages\(selectedBot, canonicalStoreMessages\)/);
});

test("stopping a TTS preview aborts in-flight loads and settles paused audio", () => {
  const stop = voiceCall.slice(voiceCall.indexOf("const stopTtsPreview"), voiceCall.indexOf("const playChunkQueue"));
  assert.match(stop, /previewGenerationRef\.current \+= 1/);
  assert.match(stop, /previewAbortRef\.current\?\.abort\(\)/);
  assert.match(stop, /settle\?\.\(\)/);
  const loop = voiceCall.slice(voiceCall.indexOf("const playChunkQueue"), voiceCall.indexOf("const onSpeakMessage"));
  assert.match(loop, /signal: controller\.signal/);
  // Every await on the load path re-checks the run is still current.
  assert.ok((loop.match(/if \(isStale\(\)\)/g) ?? []).length >= 4);
  assert.match(loop, /previewSettleRef\.current = done/);
  assert.match(loop, /URL\.revokeObjectURL\(url\)/);
});

test("starting a call stops chat playback before the mic opens (TASK-2937)", () => {
  const start = engine.slice(engine.indexOf("const onConnectButtonPress"));
  const stop = start.indexOf("stopPlaybackForCall()");
  assert.ok(stop > 0, "call start stops playback");
  assert.ok(stop < start.indexOf("await askMicrophoneAccess()"), "playback stops before the mic is requested");
});
