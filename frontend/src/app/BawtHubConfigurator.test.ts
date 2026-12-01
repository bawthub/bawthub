import assert from "node:assert/strict";
import { test } from "node:test";
import { realtimeVoiceArgs, type MultiProviderVoice } from "./BawtHubConfigurator";

const voices: MultiProviderVoice[] = [
  { id: "pocket:alba", provider: "pocket", name: "Alba", description: null, extras: {} },
  { id: "moshi-voice", provider: "moshi", name: "Moshi voice", description: null, extras: { path_on_server: "vctk/voice.wav" } },
];

test("a fresh or cleared call sends an explicit null, not a voice ID", () => {
  assert.equal(JSON.stringify(realtimeVoiceArgs(null, voices)), '{"voice":null}');
});

test("a custom Pocket choice stays explicit even without a catalog match", () => {
  assert.equal(realtimeVoiceArgs("pocket:missing", voices).voice, "pocket:missing");
  assert.deepEqual(realtimeVoiceArgs("pocket:alba", voices), { voice: "pocket:alba", voiceName: "Alba" });
});

test("a known Moshi voice still uses its engine path", () => {
  assert.equal(realtimeVoiceArgs("moshi-voice", voices).voice, "vctk/voice.wav");
});
