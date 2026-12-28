import assert from "node:assert/strict";
import { test } from "node:test";

test("tenant without voice answers that it has no voice", async () => {
  const original = process.env.BAWTHUB_VOICE_BACKEND_URL;
  delete process.env.BAWTHUB_VOICE_BACKEND_URL;
  try {
    const { voiceProxyRoutes } = await import("./voice-proxy");
    const { installCapabilitiesRoutes } = await import("./install-capabilities");
    const capability = await installCapabilitiesRoutes.request("/api/system/capabilities");
    assert.equal(capability.status, 200);
    assert.equal(capability.headers.get("cache-control"), "no-store");
    assert.equal((await capability.json() as { voice: boolean }).voice, false);
    const providers = await voiceProxyRoutes.request("/api/v1/tts/providers");
    assert.equal(providers.status, 503);
    assert.deepEqual(await providers.json(), { error: "Voice backend not configured", code: "voice_not_configured" });
  } finally {
    if (original !== undefined) process.env.BAWTHUB_VOICE_BACKEND_URL = original;
  }
});
