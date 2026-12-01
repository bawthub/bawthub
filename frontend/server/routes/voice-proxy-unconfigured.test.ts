import assert from "node:assert/strict";
import { test } from "node:test";

test("tenant without voice returns a successful absent capability", async () => {
  const original = process.env.BAWTHUB_VOICE_BACKEND_URL;
  delete process.env.BAWTHUB_VOICE_BACKEND_URL;
  try {
    const { voiceProxyRoutes } = await import("./voice-proxy");
    const capability = await voiceProxyRoutes.request("/api/chat/voice-capability");
    assert.equal(capability.status, 200);
    assert.equal(capability.headers.get("cache-control"), "no-store");
    assert.deepEqual(await capability.json(), { configured: false });
    const providers = await voiceProxyRoutes.request("/api/v1/tts/providers");
    assert.equal(providers.status, 503);
    assert.deepEqual(await providers.json(), { error: "Voice backend not configured" });
  } finally {
    if (original !== undefined) process.env.BAWTHUB_VOICE_BACKEND_URL = original;
  }
});
