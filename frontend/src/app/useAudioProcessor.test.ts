import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

// TASK-3385: the call opens the mic itself (getUserMedia) and hands the
// recorder a source on the call's own AudioContext.
class Mic {
  static nextOpen: ReturnType<typeof deferred> | null = null;
  static streams: Mic[] = [];
  track = { stopped: false, stop: () => { this.track.stopped = true; } };
  getTracks() { return [this.track]; }
  getAudioTracks() { return [this.track]; }
}
Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
  userAgent: "test",
  mediaDevices: {
    enumerateDevices: async () => [],
    getUserMedia: async () => {
      const gate = Mic.nextOpen;
      Mic.nextOpen = null;
      await gate?.promise;
      const mic = new Mic();
      Mic.streams.push(mic);
      return mic;
    },
  },
} });
type Source = { context: unknown; stream: Mic; connect(to: { stream?: Mic }): void; disconnect(): void };
class Recorder {
  static instances: Recorder[] = [];
  static nextStart: ReturnType<typeof deferred> | null = null;
  gate = Recorder.nextStart;
  closeCalls = 0;
  source: Source;
  get track() { return this.source.stream.track; }
  ondataavailable: (data: Uint8Array) => void = () => {};
  constructor(config: { sourceNode: Source }) {
    this.source = config.sourceNode;
    Recorder.instances.push(this); Recorder.nextStart = null;
  }
  async start() { await this.gate?.promise; }
  async stop() {}
  async close() { this.closeCalls++; }
}
class Context {
  static instances: Context[] = [];
  static failResume = false;
  static failWorklet = false;
  state = "suspended";
  sampleRate = 48000;
  destination = {};
  audioWorklet = { addModule: async () => { if (Context.failWorklet) throw new Error("Worklet unavailable"); } };
  constructor() { Context.instances.push(this); }
  createAnalyser() { return { fftSize: 0, disconnect() {} }; }
  createMediaStreamSource(stream: Mic): Source { return { context: this, stream, connect(to) { to.stream = stream; }, disconnect() {} }; }
  createGain() { return { context: this, gain: { value: 1, setValueAtTime() {} }, connect() {}, disconnect() {} }; }
  currentTime = 0;
  async suspend() { this.become("suspended"); }
  async resume() { if (Context.failResume) throw new Error("Audio blocked"); this.state = "running"; }
  async close() { this.state = "closed"; }
  onState = new Set<() => void>();
  addEventListener(_: string, f: () => void) { this.onState.add(f); }
  removeEventListener(_: string, f: () => void) { this.onState.delete(f); }
  become(state: string) { this.state = state; this.onState.forEach((f) => f()); }
}
class Worklet {
  static instances: Worklet[] = [];
  disconnected = false;
  sent: { type: string; frame?: Float32Array }[] = [];
  port: { postMessage(m: { type: string }): void; onmessage?: (e: { data: object }) => void } = { postMessage: (m) => { this.sent.push(m); } };
  constructor() { if (Context.failWorklet) throw new Error("Missing worklet"); Worklet.instances.push(this); }
  connect(to: unknown) { return to; }
  disconnect() { this.disconnected = true; }
}
class Decoder {
  static instances: Decoder[] = [];
  terminated = false;
  onmessage!: (event: { data: unknown }) => void;
  constructor() { Decoder.instances.push(this); }
  postMessage() {}
  terminate() { this.terminated = true; }
}
mock.module("opus-recorder", { defaultExport: Recorder });
Object.defineProperties(globalThis, {
  AudioContext: { configurable: true, value: Context },
  AudioWorkletNode: { configurable: true, value: Worklet },
  Worker: { configurable: true, value: Decoder },
});
let useAudioProcessor: typeof import("./useAudioProcessor").useAudioProcessor;
before(async () => { ({ useAudioProcessor } = await import("./useAudioProcessor")); });
function setup(onData: (data: Uint8Array) => void = () => {}) {
  let api!: ReturnType<typeof useAudioProcessor>;
  function Capture() { api = useAudioProcessor(onData); return null; }
  renderToString(createElement(Capture));
  return api;
}

test("startup waits for recorder acquisition and deduplicates pending starts", async () => {
  const api = setup();
  const gate = deferred();
  Recorder.nextStart = gate;
  const pending = api.setupAudio();
  assert.equal(api.setupAudio(), pending);
  await settle();
  assert.equal(api.audioProcessor.current, null);
  gate.resolve();
  const processor = await pending;
  assert.equal(api.audioProcessor.current, processor);
  api.shutdownAudio();
  await settle();
  assert.equal(Recorder.instances.at(-1)!.closeCalls, 1);
});

test("early encoder output waits for explicit session activation", async () => {
  const sent: Uint8Array[] = [];
  const api = setup((page) => sent.push(page));
  const gate = deferred();
  Recorder.nextStart = gate;
  const pending = api.setupAudio();
  await settle();
  const recorder = Recorder.instances.at(-1)!;
  const header = new Uint8Array([79, 103, 103, 83, 0, 2]);
  recorder.ondataavailable(header);
  assert.deepEqual(sent, []);
  gate.resolve();
  await pending;
  assert.deepEqual(sent, []);
  api.startInput();
  assert.deepEqual(sent, [header]);
  const audio = new Uint8Array([79, 103, 103, 83, 0, 0]);
  recorder.ondataavailable(audio);
  assert.deepEqual(sent, [header, audio]);
  api.shutdownAudio();
  await settle();
  recorder.ondataavailable(audio);
  assert.equal(sent.length, 2);
});

test("mic refusal propagates, cleans both audio resources, and allows retry", async () => {
  const api = setup();
  const gate = deferred();
  Mic.nextOpen = gate;
  const recorders = Recorder.instances.length;
  const pending = api.setupAudio();
  const rejected = assert.rejects(pending, /Permission denied/);
  await settle();
  gate.reject(new DOMException("Permission denied", "NotAllowedError"));
  await rejected;
  assert.equal(api.audioProcessor.current, null);
  assert.equal(Recorder.instances.length, recorders);
  assert.equal(Context.instances.at(-1)!.state, "closed");
  assert.equal(Worklet.instances.at(-1)!.disconnected, true);
  assert.equal(Decoder.instances.at(-1)!.terminated, true);
  await api.setupAudio();
  api.shutdownAudio();
  await settle();
});

test("the encoder records from the call's own AudioContext, not a second one", async () => {
  const api = setup();
  const processor = await api.setupAudio();
  const recorder = Recorder.instances.at(-1)!;
  assert.equal(recorder.source.context, processor.audioContext);
  assert.equal(recorder.source.stream, Mic.streams.at(-1));
  api.shutdownAudio();
  await settle();
  assert.equal(recorder.track.stopped, true);
});

test("a hands-free call asks for its mic behind the phone call, keeps what it hears while the audio is built, and is on once sound arrives (TASK-4537)", async (t) => {
  const asked: string[] = [];
  let onMic: (d: { pcm: string }) => void = () => {};
  const before = ["window", "document"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  t.after(() => { for (const [k, d] of before) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k); });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "visible" } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { Capacitor: {
    nativePromise: async (_: string, method: string) => {
      asked.push(method);
      if (method === "callMicStart") Context.instances.at(-1)!.become("interrupted");
      return { ok: true };
    },
    addListener: (_: string, event: string, f: typeof onMic) => { if (event === "callMic") onMic = f; return { remove() {} }; },
  } } });
  const loaded = deferred();
  const api = setup();
  const gate = deferred();
  const first = Worklet.instances.length;
  const pending = api.setupAudio(true, () => { asked.push("phone call"); return gate.promise.then(() => ({ on: new Promise(() => {}) })); });
  let on = false;
  void pending.then(() => { on = true; });
  await Promise.resolve();
  Context.instances.at(-1)!.audioWorklet.addModule = () => loaded.promise;
  await turn();
  assert.deepEqual(asked, ["phone call"], "the phone call goes first");
  gate.resolve();
  await turn();
  assert.deepEqual(asked, ["phone call", "callMicStart"], "asked for before iOS put the phone call on, and before the page's audio is built");
  const micNodes = () => Worklet.instances.slice(first).filter((w) => w.sent.some((m) => "samples" in m));
  onMic({ pcm: btoa("\0\0\0\0") });
  onMic({ pcm: btoa("\0\0\0\0\0\0") });
  await turn();
  assert.equal(micNodes().length, 0);
  assert.equal(on, false);
  loaded.resolve();
  const processor = await pending;
  onMic({ pcm: btoa("\0\0") });
  const sent = micNodes().map((w) => w.sent.map((m) => { const { samples, early } = m as unknown as { samples: Float32Array; early: boolean }; return [samples.length, early]; }));
  assert.deepEqual(sent, [[[4, true], [6, true], [2, false]]], "the first words come first, marked so none are dropped");
  assert.equal(processor.audioContext.state, "running");
  const paused = t.mock.method(processor.audioContext, "suspend");
  const start = Date.now();
  const clock = t.mock.method(Date, "now", () => start);
  onMic({ pcm: btoa("\0\0") });
  clock.mock.mockImplementation(() => start + 700);
  onMic({ pcm: btoa("\0\0") });
  assert.equal(paused.mock.callCount(), 1, "the mic's sound restarts audio whose clock stands still (TASK-4506)");
  clock.mock.restore();
  await turn();
  api.shutdownAudio();
  await settle();
  assert.equal(Context.instances.at(-1)!.onState.size, 0);
});

test("a hands-free call given up or hung up before its mic opens closes only its own mic, and says it was given up (TASK-4537)", async (t) => {
  const before = ["window", "document"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  t.after(() => { for (const [k, d] of before) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k); });
  const asked: string[] = [];
  let answer: Promise<unknown> = new Promise(() => {});
  Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "visible" } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { Capacitor: {
    nativePromise: (_: string, method: string) => { asked.push(method); return method === "callMicStart" ? answer : Promise.resolve({ ok: true }); },
    addListener: () => ({ remove() {} }),
  } } });
  const { CallGivenUp } = await import("./nativeShell/handsFree");
  const api = setup();

  const early = assert.rejects(api.setupAudio(true, () => new Promise(() => {})), /cancelled/);
  await turn();
  api.shutdownAudio();
  await early;
  assert.deepEqual(asked, [], "its mic was never asked for");

  const first = assert.rejects(api.setupAudio(true), /cancelled/);
  await turn();
  api.shutdownAudio();
  assert.deepEqual(asked, ["callMicStart", "callMicStop"], "closed at once");
  answer = Promise.resolve({ ok: false, error: "cancelled" });
  await assert.rejects(api.setupAudio(true), CallGivenUp);
  await first;
  assert.deepEqual(asked, ["callMicStart", "callMicStop", "callMicStart", "callMicStop"]);

  answer = new Promise(() => {});
  await assert.rejects(api.setupAudio(true, async () => ({ on: Promise.reject(new Error("The app stopped responding")) })), /stopped responding/);
});

test("repeated calls close the recorder's own context, not merely stop capture", async () => {
  const api = setup();
  for (let i = 0; i < 3; i++) {
    await api.setupAudio();
    const recorder = Recorder.instances.at(-1)!;
    api.shutdownAudio();
    api.shutdownAudio();
    await settle();
    assert.equal(recorder.closeCalls, 1);
    assert.equal(recorder.track.stopped, true);
    assert.equal(Context.instances.at(-1)!.state, "closed");
  }
});

test("cancelled late acquisition releases its stream without replacing the next call", async () => {
  const api = setup();
  const gate = deferred();
  Recorder.nextStart = gate;
  const pending = api.setupAudio();
  const rejected = assert.rejects(pending, /cancelled/);
  await settle();
  const old = Recorder.instances.at(-1)!;
  api.shutdownAudio();
  const next = await api.setupAudio();
  gate.resolve();
  await rejected;
  assert.equal(old.track.stopped, true);
  assert.equal(old.closeCalls, 1);
  assert.equal(api.audioProcessor.current, next);
  assert.equal(Recorder.instances.at(-1)!.closeCalls, 0);
  api.shutdownAudio();
  await settle();
});

test("TASK-4539: a silenced call sends nothing more and its voice stops at once, before the audio is closed", async () => {
  const sent: Uint8Array[] = [];
  const api = setup((data) => sent.push(data));
  const processor = await api.setupAudio();
  api.startInput();
  const recorder = Recorder.instances.at(-1)!;
  recorder.ondataavailable(new Uint8Array([1]));
  const before = sent.length;
  api.silence();
  recorder.ondataavailable(new Uint8Array([2]));
  assert.equal(sent.length, before);
  assert.equal((recorder.track as { enabled?: boolean }).enabled, false);
  assert.equal(processor.outputGain!.gain.value, 0);
  assert.equal(Worklet.instances.at(-1)!.sent.at(-1)!.type, "reset");
  assert.equal(api.audioProcessor.current, processor, "hanging up still closes it");
  api.shutdownAudio();
  await settle();
  assert.equal(recorder.track.stopped, true);
});

test("TASK-4539: an encoder that hangs or a step that fails leaves neither the mic nor the audio open", async (t) => {
  const api = setup();
  for (const breakIt of [
    (r: Recorder) => { r.stop = () => new Promise(() => {}); },
    (r: Recorder) => { r.stop = async () => { throw new Error("encoder"); }; r.close = async () => { throw new Error("closed"); }; },
  ]) {
    const processor = await api.setupAudio();
    const recorder = Recorder.instances.at(-1)!;
    breakIt(recorder);
    processor.stopKeepAlive = () => { throw new Error("keep-alive"); };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    api.shutdownAudio();
    assert.equal(recorder.track.stopped, true, "the mic closes at once");
    await Promise.resolve();
    t.mock.timers.tick(2000);
    t.mock.timers.reset();
    await settle();
    assert.equal(Context.instances.at(-1)!.state, "closed");
  }
});

for (const failure of ["failResume", "failWorklet"] as const) {
  test(`${failure} releases partially acquired audio resources`, async () => {
    const api = setup();
    Context[failure] = true;
    try { await assert.rejects(api.setupAudio(), /Audio blocked|Worklet unavailable/); }
    finally { Context[failure] = false; }
    assert.equal(Context.instances.at(-1)!.state, "closed");
    assert.equal(api.audioProcessor.current, null);
  });
}

test("a cut reply goes quiet, its late audio never plays, and the next reply's words keep time", async () => {
  const api = setup();
  const processor = await api.setupAudio();
  const { useVoiceCallControls } = await import("./voiceCallControls");
  useVoiceCallControls.getState().clearBotSpeech();
  const spoken = () => useVoiceCallControls.getState().botReply;
  const worklet = Worklet.instances.at(-1)!;
  const decoded = () => Decoder.instances.at(-1)!.onmessage({ data: [new Float32Array(48_000)] });
  const audio = () => worklet.sent.filter((m) => m.type === "audio").length;
  processor.replyStarted!();
  decoded();
  assert.equal(audio(), 1);
  processor.cutReply!();
  assert.equal(worklet.sent.at(-1)!.type, "reset");
  worklet.port.onmessage!({ data: { playedSamples: 48_000 } }); // the emptied player counts it as gone
  decoded(); // was still in the decoder
  assert.equal(audio(), 1);
  processor.replyStarted!();
  processor.words!.add("next", 2.5); // half a second into the next reply
  decoded();
  assert.equal(audio(), 2);
  assert.equal(spoken(), "");
  worklet.port.onmessage!({ data: { playedSamples: 48_000 + 12_000 } });
  assert.equal(spoken(), "");
  worklet.port.onmessage!({ data: { playedSamples: 48_000 + 24_000 } });
  assert.equal(spoken(), "next");
  api.shutdownAudio();
  await settle();
});

test("in an iPhone app with its own player, the call's voice goes to the app, and a cut reply stops there too", async (t) => {
  const before = ["window", "document"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  t.after(() => { for (const [k, d] of before) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k); });
  const sent: string[] = [];
  let onMic: (d: { pcm: string }) => void = () => {};
  Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "visible" } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { btoa, Capacitor: {
    nativePromise: async (_: string, method: string) => {
      if (method === "info") return { platform: "ios", capabilities: ["handsFree", "systemCall", "speechOut"] };
      sent.push(method);
      if (method === "callMicStart") setImmediate(() => onMic({ pcm: btoa("\0\0") }));
      return { ok: true };
    },
    addListener: (_: string, event: string, f: typeof onMic) => { if (event === "callMic") onMic = f; return { remove() {} }; },
  } } });
  const { resetShellInfoForTests, shellInfo } = await import("@/lib/nativeShell");
  t.after(resetShellInfoForTests);
  await shellInfo();
  const loop = { playing: false };
  Object.defineProperty(globalThis, "Audio", { configurable: true, value: class {
    get paused() { return !loop.playing; }
    async play() { loop.playing = true; }
    pause() { loop.playing = false; }
    removeAttribute() {}
    load() {}
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, "Audio"); });
  const wires: [unknown, unknown][] = [];
  const node = () => ({ context: {}, gain: { value: 1, setValueAtTime() {} }, delayTime: { value: 0 }, fftSize: 0, disconnect() {},
    connect(to: unknown) { wires.push([this, to]); return to; } });
  const proto = Context.prototype as unknown as Record<string, unknown>;
  const { createGain } = proto;
  Object.assign(proto, { createGain: node, createDelay: node, createMediaStreamDestination: () => ({}) });
  t.after(() => { proto.createGain = createGain; delete proto.createDelay; delete proto.createMediaStreamDestination; });

  const api = setup();
  const first = Worklet.instances.length;
  const processor = await api.setupAudio(true);
  const [, tap] = Worklet.instances.slice(first);
  const outputs = wires.filter(([from]) => from === processor.outputGain).map(([, to]) => to);
  assert.deepEqual(outputs, [tap], "the voice reaches the app's player and not the page's output");
  tap!.port.onmessage!({ data: { pcm: new Int16Array(1920), sound: true, epoch: 0 } });
  assert.ok(sent.includes("speechFrame"));
  processor.cutReply!();
  assert.equal(sent.at(-1), "speechClear");
  assert.equal(loop.playing, true, "keeps the page's audio running while the app is off screen (TASK-4554)");
  api.shutdownAudio();
  await settle();
  assert.equal(loop.playing, false);
});

test("a phone mic that never delivers sound fails the call and is closed, and a call given up stops waiting at once (TASK-4536)", async (t) => {
  const before = ["window", "document"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  t.after(() => { for (const [k, d] of before) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k); });
  const asked: string[] = [];
  Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "visible" } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { Capacitor: {
    nativePromise: async (_: string, method: string) => { asked.push(method); return { ok: true }; },
    addListener: () => ({ remove() {} }),
  } } });
  t.mock.timers.enable({ apis: ["setInterval"] });
  const api = setup();
  const silent = api.setupAudio(true);
  const failed = assert.rejects(silent, /microphone didn't start/);
  await turn();
  assert.deepEqual(asked, ["callMicStart"]);
  t.mock.timers.tick(9_000);
  await turn();
  assert.deepEqual(asked, ["callMicStart"], "still waiting");
  t.mock.timers.tick(1_000);
  await failed;
  assert.deepEqual(asked, ["callMicStart", "callMicStop"]);
  assert.equal(api.audioProcessor.current, null);
  assert.equal(Context.instances.at(-1)!.state, "closed");

  const givenUp = api.setupAudio(true);
  const cancelled = assert.rejects(givenUp, /cancelled/);
  await turn();
  api.shutdownAudio();
  await cancelled;
  assert.deepEqual(asked.slice(2), ["callMicStart", "callMicStop"], "its mic is closed before another call opens one");
});

test("a call whose app went to the background starts once the page's audio runs again, and recovers later too (TASK-4536)", async (t) => {
  const before = ["window", "document"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  t.after(() => {
    Context.failResume = false;
    for (const [k, d] of before) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k);
  });
  let onMic: (d: unknown) => void = () => {};
  Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "visible" } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { Capacitor: {
    nativePromise: async (_: string, method: string) => {
      // As on an iPhone: interrupted in the background, where resuming fails, and no state change on return.
      if (method === "callMicStart") { Context.failResume = true; Context.instances.at(-1)!.become("interrupted"); }
      return { ok: true };
    },
    addListener: (_: string, event: string, f: typeof onMic) => { if (event === "callMic") onMic = f; return { remove() {} }; },
  } } });
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 100_000 });
  const api = setup();
  let started = false;
  const starting = api.setupAudio(true).then(() => { started = true; });
  await turn();
  const context = Context.instances.at(-1)!;
  const frame = async () => { onMic({ pcm: btoa("\0\0") }); await turn(); };
  await frame();
  assert.equal(started, false, "mic sound the page can't use is not a call");
  Context.failResume = false;
  t.mock.timers.tick(1_000);
  await frame();
  assert.equal(context.state, "running");
  await frame();
  await starting;
  Context.failResume = true;
  context.become("interrupted");
  Context.failResume = false;
  t.mock.timers.tick(1_000);
  await frame();
  assert.equal(context.state, "running", "mid-call as well");
  api.shutdownAudio();
});

test("the phone's mic sends sound but the page's audio stays stopped: that attempt ends in 3 s on screen, and new audio can start (TASK-4862)", async (t) => {
  const before = ["window", "document"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  t.after(() => {
    Context.failResume = false;
    for (const [k, d] of before) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k);
  });
  const { PageAudioStopped } = await import("./nativeShell/handsFree");
  let onMic: (d: unknown) => void = () => {};
  const page = { visibilityState: "hidden" };
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { Capacitor: {
    nativePromise: async () => ({ ok: true }),
    addListener: (_: string, event: string, f: typeof onMic) => { if (event === "callMic") onMic = f; return { remove() {} }; },
  } } });
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 100_000 });
  Context.failResume = true;
  const api = setup();
  const errors: unknown[] = [];
  const failed = api.setupAudio(true).catch((e: unknown) => { errors.push(e); });
  await turn();
  const second = async () => { onMic({ pcm: btoa("\0\0") }); t.mock.timers.tick(1_000); await turn(); };
  for (let i = 0; i < 4; i++) await second();
  assert.equal(errors.length, 0, "off screen it waits");
  page.visibilityState = "visible";
  await second();
  await second();
  assert.equal(errors.length, 0);
  await second();
  await failed;
  const [error] = errors;
  assert.ok(error instanceof PageAudioStopped);
  assert.deepEqual(error.details, { state: "suspended", frames: 7, resume: "Error: Audio blocked" });
  assert.equal(Context.instances.at(-1)!.state, "closed");

  Context.failResume = false;
  const again = api.setupAudio(true);
  await turn();
  await second();
  await second();
  assert.ok(await again);
  api.shutdownAudio();
});
