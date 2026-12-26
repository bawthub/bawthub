import assert from "node:assert/strict";
import test from "node:test";
import { createTtsSettingsApi } from "./ttsSettingsApi";

const api = createTtsSettingsApi("https://backend.test");

test("Pocket registration sends original multipart data without a JSON content type", async (t) => {
  const data = new FormData();
  data.set("voice_id", "melina");
  data.set("reference", new Blob(["reference"], { type: "audio/wav" }), "sample.wav");
  data.set("consent_attested", "true");
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://backend.test/v1/tts/admin/pocket/voices");
    assert.equal(init.method, "POST");
    assert.equal(init.body, data);
    assert.equal(new Headers(init.headers).has("Content-Type"), false);
    return Response.json({ id: "pocket:melina", name: "Melina", enabled: true, config: {} });
  });
  assert.equal((await api.registerPocketVoice(data)).id, "pocket:melina");
});

test("Pocket worker failure is visible, not an empty successful catalog", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "Pocket worker unavailable" }, { status: 503 }));
  await assert.rejects(api.pocketWorkerVoices(), /Pocket worker unavailable/);
});

test("Pocket save patches only its changed fields; no default-provider switch", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://backend.test/v1/tts/admin/settings/pocket");
    assert.equal(init.method, "PATCH");
    assert.deepEqual(JSON.parse(String(init.body)), { enabled: true });
    return Response.json({ settings: { enabled: true }, changed: true, restart_required: false });
  });
  assert.equal((await api.patchSettings("pocket", { enabled: true })).restart_required, false);
});

test("Clone catalog updates preserve the namespaced identity", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://backend.test/v1/tts/admin/voices/pocket/pocket%3Amelina");
    assert.equal(init.method, "PUT");
    return Response.json({ id: "pocket:melina", name: "Melina", enabled: false, config: {} });
  });
  assert.equal((await api.putVoice("pocket", "pocket:melina", { enabled: false, config: {} })).enabled, false);
});
