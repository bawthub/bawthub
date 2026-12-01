import assert from "node:assert/strict";
import test from "node:test";
import { auditionKey, fetchAudition } from "./audition";

test("personal WAV audition sends the selected bytes to Pocket preview, not registration", async () => {
  const file = new File(["RIFFtest"], "owned.wav", { type: "audio/wav" });
  const source = { kind: "pocket-file" as const, file };
  let calls = 0;
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls += 1;
    assert.equal(String(input), "https://backend/v1/tts/audition/pocket");
    assert.equal(init?.method, "POST");
    assert.equal((init?.body as FormData).get("reference"), file);
    assert.equal((init?.body as FormData).get("text"), "Hi");
    return new Response(new Blob(["WAV"]), { status: 200 });
  };
  const audio = await fetchAudition("https://backend", source, "Hi", undefined, fakeFetch as typeof fetch);
  assert.equal(await audio.text(), "WAV");
  assert.equal(calls, 1);
  assert.equal(auditionKey(source), auditionKey(source));
  assert.notEqual(auditionKey(source), auditionKey({ kind: "pocket-file", file: new File(["different"], "owned.wav") }));
});

test("a listed voice previews through the fixed-line endpoint by its picker id", async () => {
  const source = { kind: "listed" as const, voice: "azure:en-US-AndrewNeural" };
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), "https://backend/v1/tts/voice-sample");
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), { voice: "azure:en-US-AndrewNeural" });
    return new Response(new Blob(["WAV"]), { status: 200 });
  };
  const audio = await fetchAudition("https://backend", source, "ignored", undefined, fakeFetch as typeof fetch);
  assert.equal(await audio.text(), "WAV");
  assert.equal(auditionKey(source), "listed:azure:en-US-AndrewNeural");
});
