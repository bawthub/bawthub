import assert from "node:assert/strict";
import test from "node:test";
import { isBackgroundRequest } from "@/lib/backgroundRequest";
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

test("a listed voice previews by its picker id, speaking the line when there is one", async () => {
  const source = { kind: "listed" as const, voice: "azure:en-US-AndrewNeural" };
  const sent: unknown[] = [];
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), "https://backend/v1/tts/voice-sample");
    assert.equal(isBackgroundRequest(input, init), true, "the row shows a failure, not the app-wide notice");
    assert.equal(new Headers(init?.headers).get("Content-Type"), "application/json");
    assert.equal(init?.method, "POST");
    sent.push(JSON.parse(String(init?.body)));
    return new Response(new Blob(["WAV"]), { status: 200 });
  };
  const audio = await fetchAudition("https://backend", source, "My line.", undefined, fakeFetch as typeof fetch);
  await fetchAudition("https://backend", source, "", undefined, fakeFetch as typeof fetch);
  assert.deepEqual(sent, [{ voice: source.voice, text: "My line." }, { voice: source.voice }]);
  assert.equal(await audio.text(), "WAV");
  assert.equal(auditionKey(source), "listed:azure:en-US-AndrewNeural");
});

test("a call voice plays its shipped recording, with no voice backend and no charge", async () => {
  const source = { kind: "call" as const, voice: "marin" };
  const asked: string[] = [];
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${input}`);
    return new Response(new Blob(["MP3"]), { status: 200 });
  };
  assert.equal(await (await fetchAudition("", source, "", undefined, fakeFetch as typeof fetch)).text(), "MP3");
  assert.deepEqual(asked, ["GET /voice-samples/openai-live/marin.mp3"]);
  assert.notEqual(auditionKey(source), auditionKey({ kind: "listed", voice: "marin" }));
});
