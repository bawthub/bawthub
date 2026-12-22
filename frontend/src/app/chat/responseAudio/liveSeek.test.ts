import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  applyResponseAudioEvent, captureLiveFrame, playResponseAudio, pauseResponseAudio, registerLiveSink, resetResponseAudioForTests, seekLiveSpeech,
  seekResponseAudio, setCallActive, stopResponseAudioForDictation, setLiveSpeech, startBubbleSpeech, endBubbleSpeech, noteLiveTurn, useResponseAudio,
} from "./responseAudioStore";
import { encodeCapturedWav } from "./capturedWav";

// Minimal HTMLAudioElement stand-in: events fire synchronously when asked.
class FakeAudio {
  static last: FakeAudio | null = null;
  src = "";
  currentTime = 0;
  duration = NaN;
  paused = true;
  preload = "";
  plays = 0;
  private listeners = new Map<string, Array<{ fn: () => void; once: boolean }>>();
  constructor() { FakeAudio.last = this; }
  addEventListener(type: string, fn: () => void, opts?: { once?: boolean }) {
    const l = this.listeners.get(type) ?? [];
    l.push({ fn, once: !!opts?.once });
    this.listeners.set(type, l);
  }
  emit(type: string) {
    const l = this.listeners.get(type) ?? [];
    this.listeners.set(type, l.filter((x) => !x.once));
    for (const x of l) x.fn();
  }
  play() { this.paused = false; this.plays++; this.emit("play"); return Promise.resolve(); }
  pause() { this.paused = true; this.emit("pause"); }
}
(globalThis as unknown as { Audio: unknown }).Audio = FakeAudio;

after(() => resetResponseAudioForTests()); // closes the BroadcastChannel

const RATE = 1000;
const frame = (n: number) => new Float32Array(n).fill(0.5);

function startLive() {
  resetResponseAudioForTests();
  const calls: string[] = [];
  registerLiveSink({ hold: () => calls.push("hold"), release: () => calls.push("release"), flush: () => calls.push("flush") });
  setLiveSpeech(true, "t1");
  bind("t1", "m1");
  return calls;
}

function bind(turn: string, id: string) {
  applyResponseAudioEvent({ _type: "response_audio", turn_id: turn, assistant_message_id: id, status: "recording", available: false });
}

test("frames reach the live output until a seek detaches the reply", async () => {
  const calls = startLive();
  assert.equal(captureLiveFrame(frame(2000), RATE), true);
  assert.equal(useResponseAudio.getState().liveCapturedSec, 2);
  seekLiveSpeech("m1", 0.5);
  await Promise.resolve();
  const el = FakeAudio.last!;
  assert.ok(calls.includes("flush"), "queued live speech dropped");
  assert.ok(calls.includes("hold"), "live output held while the capture plays");
  assert.match(el.src, /^blob:/);
  el.emit("loadedmetadata");
  assert.equal(el.currentTime, 0.5);
  assert.equal(useResponseAudio.getState().activeId, "m1");
  // Later speech is still captured but stays off the live output.
  assert.equal(captureLiveFrame(frame(1000), RATE), false);
  assert.equal(useResponseAudio.getState().liveCapturedSec, 3);
});

test("a seek clamps to what has arrived", () => {
  startLive();
  captureLiveFrame(frame(1500), RATE);
  seekLiveSpeech("m1", 99);
  assert.equal(useResponseAudio.getState().positionSec, 1.5);
});

test("playback grows with the capture and waits at the live edge", async () => {
  startLive();
  captureLiveFrame(frame(1000), RATE);
  seekLiveSpeech("m1", 0);
  const el = FakeAudio.last!;
  captureLiveFrame(frame(1000), RATE);
  const firstSrc = el.src;
  el.emit("ended"); // more arrived: reload and continue from the old end
  assert.notEqual(el.src, firstSrc);
  el.emit("loadedmetadata");
  assert.equal(el.currentTime, 1);
  el.emit("ended"); // caught up while speech continues: wait
  assert.equal(useResponseAudio.getState().playing, false);
  const plays = el.plays;
  captureLiveFrame(frame(200), RATE); // under the rebuild threshold
  assert.equal(el.plays, plays);
  captureLiveFrame(frame(400), RATE);
  await Promise.resolve();
  assert.equal(el.plays, plays + 1, "resumes once enough new speech arrives");
  el.emit("loadedmetadata");
  assert.equal(el.currentTime, 2);
});

test("the reply ending flushes the remaining tail to a waiting replay", () => {
  startLive();
  captureLiveFrame(frame(1000), RATE);
  seekLiveSpeech("m1", 0);
  const el = FakeAudio.last!;
  el.emit("ended");
  captureLiveFrame(frame(100), RATE); // tail under the threshold
  const plays = el.plays;
  setLiveSpeech(false);
  assert.equal(el.plays, plays + 1);
});

test("a new reply's frames go to the live output again", () => {
  startLive();
  captureLiveFrame(frame(1000), RATE);
  seekLiveSpeech("m1", 0);
  assert.equal(captureLiveFrame(frame(10), RATE), false);
  setLiveSpeech(false);
  setLiveSpeech(true, "t2");
  assert.equal(captureLiveFrame(frame(10), RATE), true);
});

test("calls own the output: no live seek during a call", () => {
  startLive();
  captureLiveFrame(frame(1000), RATE);
  setCallActive(true);
  seekLiveSpeech("m1", 0);
  assert.equal(useResponseAudio.getState().notice, "Replay is paused during a call.");
  assert.equal(captureLiveFrame(frame(10), RATE), true);
  setCallActive(false);
});

test("captured WAV header and samples", () => {
  const buf = encodeCapturedWav([new Int16Array([1, 2]), new Int16Array([3])], 3, 24000);
  const v = new DataView(buf);
  assert.equal(buf.byteLength, 50);
  assert.equal(v.getUint32(24, true), 24000);
  assert.equal(v.getUint32(40, true), 6);
  assert.deepEqual(Array.from(new Int16Array(buf, 44, 3)), [1, 2, 3]);
});

test("a call taking over never restarts a waiting live replay", async () => {
  startLive();
  captureLiveFrame(frame(1000), RATE);
  seekLiveSpeech("m1", 0);
  const el = FakeAudio.last!;
  el.emit("ended"); // waiting at the live edge
  captureLiveFrame(frame(100), RATE); // sub-threshold tail
  const plays = el.plays;
  setCallActive(true);
  await Promise.resolve();
  assert.equal(el.plays, plays);
  assert.equal(el.paused, true);
  assert.equal(useResponseAudio.getState().playing, false);
  captureLiveFrame(frame(1000), RATE);
  assert.equal(el.plays, plays);
  setCallActive(false);
});

test("rewinding at the live edge is honored when more speech arrives", () => {
  startLive();
  captureLiveFrame(frame(1000), RATE);
  seekLiveSpeech("m1", 0);
  const el = FakeAudio.last!;
  el.emit("loadedmetadata");
  el.emit("ended"); // waiting at 1 s
  seekLiveSpeech("m1", 0.2); // rewind within the loaded audio
  assert.equal(el.currentTime, 0.2);
  const src = el.src;
  captureLiveFrame(frame(600), RATE);
  assert.equal(el.src, src, "no jump back to the old edge");
  assert.equal(el.currentTime, 0.2);
});

test("only the live reply's own row can seek its speech", () => {
  startLive();
  captureLiveFrame(frame(1000), RATE);
  seekLiveSpeech("old-stale-recording", 0);
  assert.equal(useResponseAudio.getState().activeId, null);
  assert.equal(captureLiveFrame(frame(10), RATE), true, "live output untouched");
});

test("a paused live replay keeps its full audio after the next turn starts", async () => {
  startLive();
  captureLiveFrame(frame(1000), RATE);
  seekLiveSpeech("m1", 0);
  const el = FakeAudio.last!;
  pauseResponseAudio();
  captureLiveFrame(frame(2000), RATE);
  setLiveSpeech(false);
  setLiveSpeech(true, "t2");
  bind("t2", "m2");
  captureLiveFrame(frame(500), RATE);
  el.currentTime = 0.9;
  await playResponseAudio("m1");
  assert.equal(useResponseAudio.getState().durationSec, 3, "all three received seconds");
  el.emit("loadedmetadata");
  assert.equal(el.currentTime, 0.9, "cursor kept");
  assert.equal(captureLiveFrame(frame(10), RATE), true, "new reply still reaches the live output");
});

test("seeking a saved reply before playing cues it there without playing (TASK-2464)", () => {
  resetResponseAudioForTests();
  seekResponseAudio("saved-1", 17.4);
  const el = FakeAudio.last!;
  assert.match(el.src, /response-audio\/saved-1$/);
  assert.equal(el.currentTime, 17.4);
  assert.equal(el.plays, 0, "a seek alone never starts playback");
  const s = useResponseAudio.getState();
  assert.equal(s.activeId, "saved-1");
  assert.equal(s.positionSec, 17.4);
  seekResponseAudio("saved-1", 3);
  assert.equal(el.currentTime, 3, "later seeks move the loaded reply");
});

test("a bubble's Read aloud is captured and seekable like a streamed reply (TASK-3050)", async () => {
  resetResponseAudioForTests();
  const calls: string[] = [];
  registerLiveSink({ hold: () => calls.push("hold"), release: () => calls.push("release"), flush: () => calls.push("flush") });
  startBubbleSpeech("older");
  let s = useResponseAudio.getState();
  assert.equal(s.liveActive, true);
  assert.equal(s.liveBubble, true);
  assert.equal(s.liveMessageId, "older");
  assert.equal(captureLiveFrame(frame(2000), RATE), true);
  // The turn engine going idle doesn't end the bubble's read.
  setLiveSpeech(false);
  assert.equal(useResponseAudio.getState().liveActive, true);
  seekLiveSpeech("older", 1);
  await Promise.resolve();
  assert.ok(calls.includes("flush"));
  assert.equal(useResponseAudio.getState().activeId, "older");
  endBubbleSpeech("older");
  s = useResponseAudio.getState();
  assert.equal(s.liveActive, false);
  // A late frame of the detached read stays off the live output.
  assert.equal(captureLiveFrame(frame(10), RATE), false);
});

test("ending a bubble read is a no-op once a streamed reply took the output", () => {
  resetResponseAudioForTests();
  startBubbleSpeech("a");
  setLiveSpeech(true, "t9"); // only announced: the read keeps the output
  assert.equal(useResponseAudio.getState().liveBubble, true);
  noteLiveTurn("t9");
  endBubbleSpeech("a");
  assert.equal(useResponseAudio.getState().liveActive, true);
  assert.equal(useResponseAudio.getState().liveBubble, false);
});

test("dictation starting at the live edge: arriving speech never restarts the replay (TASK-3097)", async () => {
  startLive();
  captureLiveFrame(frame(1000), RATE);
  seekLiveSpeech("m1", 0);
  const el = FakeAudio.last!;
  el.emit("ended"); // caught up with the live edge: waiting for more
  assert.equal(useResponseAudio.getState().playing, false);
  const plays = el.plays;
  stopResponseAudioForDictation();
  captureLiveFrame(frame(1000), RATE);
  setLiveSpeech(false);
  await Promise.resolve();
  assert.equal(el.plays, plays);
  assert.equal(useResponseAudio.getState().playing, false);
});
