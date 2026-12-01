import assert from "node:assert/strict";
import { test } from "node:test";
import { canStartRealtimeVoice, voiceModeForBlockedCall, type HealthStatus } from "./voiceHealth";

const health = (overrides: Partial<HealthStatus>): HealthStatus => ({
  connected: "yes_request_ok", ok: false, tts_up: false, stt_up: true, llm_up: true,
  ...overrides,
});

test("Pocket microphone admission ignores unavailable Moshi when realtime services are ready", () => {
  assert.equal(canStartRealtimeVoice(health({ realtime_ready: true })), true);
  assert.equal(canStartRealtimeVoice(health({ stt_up: false, realtime_ready: false })), false);
  assert.equal(canStartRealtimeVoice(health({ llm_up: false, realtime_ready: false })), false);
});

test("older backends keep their original all-services health gate", () => {
  assert.equal(canStartRealtimeVoice(health({ ok: false })), false);
  assert.equal(canStartRealtimeVoice(health({ ok: true })), true);
  assert.equal(canStartRealtimeVoice(health({ connected: "no", ok: false })), false);
});

test("voice mode lookup reads the TTS default", async () => {
  const providers = (body: object): typeof fetch => async () => new Response(JSON.stringify(body), { status: 200 });
  assert.equal(await voiceModeForBlockedCall(providers({
    default_provider: "pocket", providers: [{ name: "pocket", healthy: true, configured: true }],
  })), "pocket");
  assert.equal(await voiceModeForBlockedCall(providers({ default_provider: null, providers: [] })), "external");
});

test("a hung voice mode lookup gives up and keeps the ordinary failure screen", async () => {
  // Never answers on its own; only the deadline's abort ends it.
  const hung: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });
  const started = Date.now();
  assert.equal(await voiceModeForBlockedCall(hung, 50), "off");
  assert.ok(Date.now() - started < 1500);
});
