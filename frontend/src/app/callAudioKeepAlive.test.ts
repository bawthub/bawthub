import assert from "node:assert/strict";
import { test } from "node:test";
import { keepCallAudioRunning, micSnapshot, restartStuckAudio, silentLoop } from "./callAudioKeepAlive";

class FakeContext extends EventTarget {
  state = "running";
  resumed = 0;
  sampleRate = 48000;
  async resume() { this.resumed++; this.state = "running"; }
}

test("a suspended or interrupted call context is resumed until stopped", () => {
  const playback = new FakeContext();
  const recorder = new FakeContext();
  const stop = keepCallAudioRunning([playback as unknown as AudioContext, recorder as unknown as AudioContext, null]);
  recorder.state = "suspended";
  recorder.dispatchEvent(new Event("statechange"));
  playback.state = "interrupted";
  playback.dispatchEvent(new Event("statechange"));
  assert.equal(recorder.resumed, 1);
  assert.equal(playback.resumed, 1);
  stop();
  recorder.state = "suspended";
  recorder.dispatchEvent(new Event("statechange"));
  assert.equal(recorder.resumed, 1);
});

test("a running context is left alone", () => {
  const ctx = new FakeContext();
  const stop = keepCallAudioRunning([ctx as unknown as AudioContext]);
  ctx.dispatchEvent(new Event("statechange"));
  assert.equal(ctx.resumed, 0);
  stop();
});

test("audio that says it runs with its clock stopped is paused and resumed, on screen only (TASK-4506)", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  const page = { visibilityState: "visible" };
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  t.after(() => { if (before) Object.defineProperty(globalThis, "document", before); else Reflect.deleteProperty(globalThis, "document"); });

  const did: string[] = [];
  let answers = true;
  const ctx = {
    state: "running", currentTime: 0,
    suspend: () => { did.push("pause"); return answers ? Promise.resolve() : new Promise<void>(() => {}); },
    resume: async () => { did.push("resume"); },
  };
  const restarts: number[] = [];
  const onSound = restartStuckAudio(ctx as unknown as AudioContext, (ms) => restarts.push(ms));
  /** The mic's sound for `ms`, a piece every 80 ms. */
  const hear = async (ms: number, clockRuns: boolean) => {
    for (let at = 0; at < ms; at += 80) {
      t.mock.timers.tick(80);
      if (clockRuns) ctx.currentTime += 0.08;
      onSound();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
  };

  await hear(3_000, true);
  assert.deepEqual(did, [], "running audio is left alone");
  await hear(500, false);
  assert.deepEqual(did, [], "a short stop is left alone");
  await hear(240, false);
  assert.deepEqual(did, ["pause", "resume"]);
  answers = false;
  await hear(1_300, false);
  assert.deepEqual(did, ["pause", "resume", "pause", "resume"], "still stuck: again, a second later, without its answer");
  assert.equal(restarts.length, 2);
  await hear(500, true);
  page.visibilityState = "hidden";
  await hear(3_000, false);
  assert.equal(did.length, 4, "off screen iOS stops it, and it is left alone");
  page.visibilityState = "visible";
  await hear(1_000, false);
  assert.equal(did.length, 6, "back on screen and still stuck");
  ctx.state = "interrupted";
  await hear(3_000, false);
  assert.equal(did.length, 6, "audio that says it stopped is resumed elsewhere");
});

test("the silent loop starts once, starts again after iOS stops it, and stays off after stop (TASK-4554)", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  let plays = 0;
  let refuse = false;
  class FakeAudio {
    static last: FakeAudio;
    loop = false;
    paused = true;
    constructor(readonly src: string) { FakeAudio.last = this; }
    async play() { plays++; if (refuse) throw new Error("refused"); this.paused = false; }
    pause() { this.paused = true; }
    did: string[] = [];
    removeAttribute(name: string) { this.did.push(`remove ${name}`); }
    load() { this.did.push("load"); }
  }
  Object.defineProperty(globalThis, "Audio", { configurable: true, value: FakeAudio });
  t.after(() => { Reflect.deleteProperty(globalThis, "Audio"); });

  const loop = silentLoop();
  loop.play();
  loop.play();
  assert.equal(plays, 1);
  assert.equal(FakeAudio.last.loop, true);
  FakeAudio.last.paused = true; // the phone call interrupts it
  refuse = true;
  t.mock.timers.tick(1_000);
  for (let frame = 0; frame < 12; frame++) loop.play();
  assert.equal(plays, 2, "a refused start is not repeated for every piece of sound");
  refuse = false;
  t.mock.timers.tick(1_000);
  loop.play();
  assert.equal(FakeAudio.last.paused, false);
  loop.stop();
  t.mock.timers.tick(1_000);
  loop.play();
  assert.equal(FakeAudio.last.paused, true);
  assert.deepEqual(FakeAudio.last.did, ["remove src", "load"], "its sound is let go, so no player stays on the lock screen");
  assert.equal(plays, 3);
});

test("the silent loop is too short for iOS to take it for the phone's music player (TASK-4664)", async (t) => {
  const made = t.mock.method(URL, "createObjectURL");
  Object.defineProperty(globalThis, "Audio", { configurable: true, value: class { removeAttribute() {} load() {} pause() {} } });
  t.after(() => { Reflect.deleteProperty(globalThis, "Audio"); });
  silentLoop().stop();
  const wav = new DataView(await (made.mock.calls[0].arguments[0] as Blob).arrayBuffer());
  const bytes = wav.getUint32(40, true);
  assert.equal(wav.byteLength, 44 + bytes);
  assert.equal(wav.getUint32(4, true), 36 + bytes);
  const seconds = bytes / wav.getUint32(28, true);
  assert.ok(seconds > 0 && seconds <= 0.95, `${seconds} s`);
});

test("mic snapshot reports the recorder context and track", () => {
  const track = { label: "Headset", readyState: "live", muted: true, enabled: true, getSettings: () => ({ sampleRate: 16000, echoCancellation: true, deviceId: "abcdef0123456789" }) };
  const snap = micSnapshot({
    audioContext: { state: "suspended", sampleRate: 48000 } as unknown as AudioContext,
    stream: { getAudioTracks: () => [track] } as unknown as MediaStream,
    encodedSamplePosition: 96000,
  });
  assert.deepEqual(snap, {
    ctxState: "suspended", ctxRate: 48000, encodedSeconds: 2,
    track: { label: "Headset", readyState: "live", muted: true, enabled: true, rate: 16000, echoCancellation: true, deviceId: "abcdef01" },
  });
  assert.equal(micSnapshot(null), null);
});
