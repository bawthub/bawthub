import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { runInNewContext } from "node:vm";
import { forgetDraws, noteDraw, noteFrame } from "../avatar/mouthLag";

// Execute the actual shipped worklet, with only its browser host replaced.
const source = readFileSync(new URL("../../../public/speech-tap-processor.js", import.meta.url), "utf8");
interface Sent { pcm: Int16Array; sound: boolean; epoch: number; at?: number }
function createTap(rate = 48_000) {
  const sent: Sent[] = [];
  let Tap!: new () => { port: { onmessage: (e: { data: object }) => void }; process: (i: Float32Array[][]) => boolean };
  runInNewContext(source, {
    sampleRate: rate,
    currentTime: 7,
    AudioWorkletProcessor: class { port = { onmessage: null, postMessage: (m: Sent) => sent.push(m) }; },
    registerProcessor: (_: string, ctor: typeof Tap) => { Tap = ctor; },
  });
  const tap = new Tap();
  const run = (quanta: number, value: number | null) => {
    for (let q = 0; q < quanta; q++) assert.equal(tap.process([value === null ? [] : [new Float32Array(128).fill(value)]]), true);
  };
  return { tap, sent, run };
}

test("the tap sends 80 ms frames at 24 kHz, clipped, then a second of silence and no more", () => {
  const { sent, run } = createTap();
  run(300, null);
  assert.equal(sent.length, 0, "nothing before the first sound");
  run(300, 2); // 38400 samples at 48 kHz: 0.8 s
  assert.equal(sent.length, 10);
  assert.equal(sent[0].pcm.length, 1920);
  assert.equal(sent[5].pcm[0], 32767);
  assert.ok(sent.every((s) => s.sound && s.at === 7));
  run(3000, 0); // 8 s
  assert.equal(sent.length, 10 + 12);
  assert.equal(sent.at(-1)!.sound, false);
});

test("a clear drops what the tap had gathered and marks what follows", () => {
  const { tap, sent, run } = createTap();
  run(20, 0.5); // less than a frame
  tap.port.onmessage({ data: { epoch: 3 } });
  run(30, 0.25);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].epoch, 3);
  assert.equal(sent[0].pcm[0], Math.round(0.25 * 32767));
});

// The page side, against a fake app and audio graph.
const calls: { method: string; options: Record<string, unknown> }[] = [];
let answer: { left: number; latency?: number } | undefined;
Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis });
(globalThis as unknown as Record<string, unknown>).Capacitor = {
  nativePromise: async (_p: string, method: string, options: Record<string, unknown>) => {
    if (method === "info") return { capabilities: ["speechOut"] };
    calls.push({ method, options });
    return answer;
  },
  addListener: () => ({ remove() {} }),
};
const posted: { epoch: number }[] = [];
class FakeNode {
  static last: FakeNode;
  port: { onmessage: ((e: { data: Sent }) => void) | null; postMessage: (m: { epoch: number }) => void } = { onmessage: null, postMessage: (m) => posted.push(m) };
  constructor() { FakeNode.last = this; }
  connect() {}
  disconnect() {}
}
(globalThis as unknown as Record<string, unknown>).AudioWorkletNode = FakeNode;
const context = { audioWorklet: { addModule: async () => {} }, createMediaStreamDestination: () => ({}) } as unknown as AudioContext;
const frame = (epoch: number, sound = true) => FakeNode.last.port.onmessage!({ data: { pcm: new Int16Array(1920), sound, epoch } });

beforeEach(() => { calls.length = posted.length = 0; });

test("frames go to the app with their stream; a clear drops late ones", async () => {
  const { connectNativeSpeech } = await import("./nativeSpeech");
  const speech = await connectNativeSpeech(context, "live");
  frame(0);
  assert.deepEqual(calls.map((c) => c.method), ["speechFrame"]);
  assert.equal(calls[0].options.stream, "live");
  assert.equal(atob(calls[0].options.pcm as string).length, 3840);
  assert.ok(speech.tail() > 0.4 && speech.tail() <= 0.5);
  speech.clear();
  frame(0); // on its way when the reply was stopped
  assert.deepEqual(calls.map((c) => c.method), ["speechFrame", "speechClear"]);
  assert.equal(speech.tail(), 0);
  speech.clear();
  assert.equal(calls.length, 2, "nothing left to drop");
  frame(posted.at(-1)!.epoch);
  assert.equal(calls.at(-1)!.method, "speechFrame");
});

test("the mouth is as late as the app is heard, and as before where that isn't known (TASK-4808)", async (t) => {
  t.after(() => { answer = undefined; });
  const { connectNativeSpeech } = await import("./nativeSpeech");
  const { useCallRoute } = await import("./callRoute");
  t.after(() => useCallRoute.getState().reset());
  const delay = { delayTime: { value: 0 }, connect: (to: unknown) => to };
  const analyser = {};
  const clock = { ...context, currentTime: 0, createDelay: () => delay, createAnalyser: () => analyser } as unknown as { currentTime: number } & AudioContext;
  const notes: Record<string, unknown>[] = [];
  const speech = await connectNativeSpeech(clock, "live", undefined, (fields) => notes.push(fields));
  assert.equal(speech.mouth({ connect: (to: unknown) => to } as unknown as AudioNode), analyser);
  const near = (seconds: number) => assert.ok(Math.abs(delay.delayTime.value - seconds) < 1e-9, `${delay.delayTime.value} is not ${seconds}`);
  /** One frame, answered `transit` seconds after it left the graph. */
  const answered = async (transit: number, left: number, latency?: number) => {
    answer = { left, latency };
    const at = clock.currentTime;
    FakeNode.last.port.onmessage!({ data: { pcm: new Int16Array(1920), sound: true, epoch: 0, at } });
    (clock as { currentTime: number }).currentTime = at + transit;
    await new Promise((resolve) => setImmediate(resolve));
  };
  near(0.47);
  useCallRoute.getState().setCurrent({ id: "s", name: "Speaker", type: "speaker" });
  for (let i = 0; i < 5; i++) await answered(0.01, 0.8);
  near(0.47); // still gathering
  await answered(0.06, 0.4);
  await answered(0.01, 0.4);
  await answered(0.09, 0.4);
  near(0.4); // 0.01 there, 0.4 waiting, 0.02 in the phone, less the mouth's own 0.03
  assert.deepEqual(notes.at(-1), { heardAfterMs: 430, mouthAfterMs: 400, avatarFps: null, avatarDrawMs: null, outputLatencyMs: 20, route: "speaker" });
  useCallRoute.getState().setCurrent({ id: "b", name: "Buds", type: "bluetooth" });
  await answered(0.01, 0.4);
  near(0.47); // an older app doesn't say how late a headset is
  for (let i = 0; i < 6; i++) await answered(0.01, 0.4, 0.2);
  near(0.58);
  // A device that draws slowly gets the sound sooner, and says so in the log.
  t.after(forgetDraws);
  for (let i = 0; i < 5; i++) { noteFrame(0.04); noteDraw(0.06); }
  await answered(0.01, 0.4, 0.2);
  near(0.61 - (0.02 + 0.02 + 0.06 + 1 / 60));
  assert.deepEqual(notes.at(-1), { heardAfterMs: 610, mouthAfterMs: 493, avatarFps: 25, avatarDrawMs: 60, outputLatencyMs: 200, route: "bluetooth" });
  noteFrame(0.05);
  const before = delay.delayTime.value;
  await answered(0.01, 0.4, 0.2);
  assert.equal(delay.delayTime.value, before, "a small change leaves the delay alone");
});

test("a pause holds an unheard reply; an idle one gives the music back", async () => {
  const { connectNativeSpeech } = await import("./nativeSpeech");
  const speech = await connectNativeSpeech(context, "saved");
  speech.hold(true);
  speech.hold(false);
  assert.equal(calls.length, 0, "idle: nothing to hold");
  frame(posted.at(-1)?.epoch ?? 0);
  speech.hold(true);
  speech.hold(true);
  speech.hold(false);
  assert.deepEqual(calls.slice(1).map((c) => [c.method, c.options.on]), [["speechHold", true], ["speechHold", false]]);
});

test("the music comes back once a reply was heard to its end, not in a pause inside it", async (t) => {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const { connectNativeSpeech } = await import("./nativeSpeech");
  let over = false;
  await connectNativeSpeech(context, "live", () => over);
  const silence = (frames: number) => { for (let i = 0; i < frames; i++) { now += 80; frame(0, false); } };
  const cleared = () => calls.filter((c) => c.method === "speechClear").length;
  frame(0);
  silence(9);
  assert.equal(cleared(), 0, "a pause keeps the music down");
  now += 80;
  frame(0);
  over = true;
  silence(5);
  assert.equal(cleared(), 0, "the last words are still on their way");
  silence(7);
  assert.equal(cleared(), 1);
  assert.equal(calls.at(-1)!.method, "speechClear", "no silence follows");
});

test("what is still unheard counts down with sound, not with trailing silence, and stops while held", async () => {
  const { SentSpeech } = await import("./nativeSpeech");
  let now = 0;
  const sent = new SentSpeech(() => now);
  for (let i = 0; i < 10; i++) { sent.sent(true); now += 0.08; }
  assert.ok(Math.abs(sent.tail() - 0.42) < 1e-9);
  sent.hold(true);
  now += 5;
  assert.ok(Math.abs(sent.tail() - 0.42) < 1e-9);
  sent.hold(false);
  for (let i = 0; i < 6; i++) { sent.sent(false); now += 0.08; }
  assert.equal(sent.tail(), 0);
  assert.equal(sent.any(), true);
});

test("an app that started late isn't thought done before it is", async () => {
  const { SentSpeech } = await import("./nativeSpeech");
  let now = 0;
  const sent = new SentSpeech(() => now);
  for (let i = 0; i < 10; i++) { sent.sent(true); now += 0.08; } // iOS took 0.8 s to hand over the audio
  sent.reported(0.72, 1); // nine frames waiting, the tenth on its way
  assert.ok(sent.tail() >= 0.8 && sent.tail() < 0.85);
  const before = sent.tail();
  sent.reported(0.1, 0);
  assert.equal(sent.tail(), before, "never cut short");
});
