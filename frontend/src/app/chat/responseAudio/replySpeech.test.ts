import assert from "node:assert/strict";
import test from "node:test";
import { fetchSavedWords, noteSpeechFrame, spokenTurn, wavWords } from "./replySpeech";

const at = (turn: string) => spokenTurn(turn)!.words.map((w) => [w.text, Math.round(w.at * 100) / 100]);

test("a turn's words, from its start", () => {
  noteSpeechFrame({ type: "turn_start", turn_id: "a" });
  noteSpeechFrame({ type: "word", turn_id: "a", text: "Hi", at: 0 });
  noteSpeechFrame({ type: "audio", turn_id: "a", t: 0.08 });
  noteSpeechFrame({ type: "word", turn_id: "a", text: "there", at: 0.4, estimated: true });
  assert.deepEqual(at("a"), [["Hi", 0], ["there", 0.4]]);
  assert.equal(spokenTurn("a")!.words[1]!.estimated, true);
  assert.equal(spokenTurn("a")!.whole, false, "not until the server is done");
  noteSpeechFrame({ type: "done", turn_id: "a" });
  assert.equal(spokenTurn("a")!.whole, true);
});

test("a turn that speaks again carries on after what it already said", () => {
  noteSpeechFrame({ type: "turn_start", turn_id: "b" });
  for (const t of [0.08, 1, 2]) noteSpeechFrame({ type: "audio", turn_id: "b", t });
  noteSpeechFrame({ type: "done", turn_id: "b" });
  noteSpeechFrame({ type: "turn_start", turn_id: "b" });
  noteSpeechFrame({ type: "word", turn_id: "b", text: "Again", at: 0.1 });
  noteSpeechFrame({ type: "audio", turn_id: "b", t: 0.08 });
  assert.deepEqual(at("b"), [["Again", 2.1]]);
  noteSpeechFrame({ type: "done", turn_id: "b" });
  assert.equal(spokenTurn("b")!.whole, true);
});

test("joined midway: times count from the first sound this tab got, and it isn't the whole reply", () => {
  noteSpeechFrame({ type: "turn_start", turn_id: "c" });
  noteSpeechFrame({ type: "word", turn_id: "c", text: "missed", at: 3 });
  noteSpeechFrame({ type: "audio", turn_id: "c", t: 10.08 });
  noteSpeechFrame({ type: "word", turn_id: "c", text: "heard", at: 11 });
  assert.deepEqual(at("c"), [["heard", 1]]);
  noteSpeechFrame({ type: "done", turn_id: "c" });
  assert.equal(spokenTurn("c")!.whole, false);
});

/** A WAV as the server saves it: fmt, words, data. */
function wav(words?: unknown[]): ArrayBuffer {
  const text = words ? new TextEncoder().encode(JSON.stringify(words)) : new Uint8Array();
  const chunk = words ? 8 + text.length + (text.length % 2) : 0;
  const out = new Uint8Array(44 + chunk);
  const view = new DataView(out.buffer);
  const put = (o: number, s: string) => out.set(new TextEncoder().encode(s), o);
  put(0, "RIFF"); put(8, "WAVE"); put(12, "fmt ");
  view.setUint32(16, 16, true);
  if (words) { put(36, "bhwd"); view.setUint32(40, text.length, true); out.set(text, 44); }
  put(36 + chunk, "data");
  return out.buffer;
}

test("a saved reply's words come out of its file, read again when they are longer than the first part", async () => {
  const words = Array.from({ length: 2000 }, (_, i) => ({ text: `word${i}`, at: i / 3 }));
  const file = wav(words);
  assert.equal(wavWords(wav()), null);
  assert.deepEqual(wavWords(wav([{ text: "Hi", at: 0 }])), [{ text: "Hi", at: 0 }]);
  const ranges: string[] = [];
  const got = await fetchSavedWords("/a", (async (_: string, init: RequestInit) => {
    const range = (init.headers as Record<string, string>).Range!;
    ranges.push(range);
    return new Response(file.slice(0, Number(range.split("-")[1]) + 1), { status: 206 });
  }) as typeof fetch);
  assert.deepEqual(got, words);
  assert.equal(ranges.length, 2);
  assert.deepEqual(await fetchSavedWords("/a", async () => { throw new Error("offline"); }), []);
});
