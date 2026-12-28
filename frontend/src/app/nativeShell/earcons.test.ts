import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { resetShellInfoForTests, shellInfo } from "@/lib/nativeShell";
import { connectCallSounds } from "./callSounds";
import { setSoundModeForTests } from "./soundMode";
import { chimesEnabled, createEarconPlayer, earconFor, HAPTICS, playEarcon, setChimesEnabled, setWorkingTone, type CallSnapshot, type Earcon } from "./earcons";

test("Call sounds: on by default, and the switch is remembered", (t) => {
  const store = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  });
  assert.equal(chimesEnabled(), true);
  setChimesEnabled(false);
  assert.equal(store.get("bawthub.shell.chimes"), "off");
  assert.equal(chimesEnabled(), false);
  setChimesEnabled(true);
  assert.equal(chimesEnabled(), true);
});

test("Working tone off silences only that cue, vibration included (TASK-4514)", async (t) => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    setWorkingTone(true);
    setSoundModeForTests(null);
    if (before) Object.defineProperty(globalThis, "window", before); else Reflect.deleteProperty(globalThis, "window");
    resetShellInfoForTests();
  });
  const buzzes: number[][] = [];
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: { Capacitor: {
    nativePromise: async (_: string, method: string, o: { pattern: number[] }) => { if (method === "haptic") buzzes.push(o.pattern); },
    addListener: () => ({ remove() {} }),
  } } });
  resetShellInfoForTests();
  setSoundModeForTests({ ringer: "vibrate", privateOutput: false });
  const play = async () => {
    for (const cue of Object.keys(HAPTICS) as Earcon[]) playEarcon(cue);
    await settled();
    return buzzes.splice(0);
  };
  const { working, ...others } = HAPTICS;
  assert.deepEqual(await play(), Object.values(HAPTICS), "on by default");
  setWorkingTone(false);
  assert.deepEqual(await play(), Object.values(others));
  setWorkingTone(true);
  assert.ok((await play()).includes(working));
});

test("every cue has its sound file", () => {
  for (const cue of Object.keys(HAPTICS)) {
    assert.ok(existsSync(new URL(`../../../public/sounds/call/${cue}.mp3`, import.meta.url)), cue);
  }
});

test("in the iPhone app a tone goes to the app's player, once it takes sound (TASK-4506)", async (t) => {
  const names = ["window", "AudioWorkletNode", "AudioContext", "fetch"];
  const before = names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  t.after(() => {
    for (const [k, d] of before) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k);
    resetShellInfoForTests();
  });
  const define = (k: string, value: unknown) => Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
  const frames: string[] = [];
  const wires: [unknown, unknown][] = [];
  let handingOver = 2;
  let started = 0;
  let taps = 0;
  class Tap { port = { postMessage() {}, onmessage: null }; constructor() { taps++; } connect() {} disconnect() {} }
  class Context {
    state = "interrupted";
    currentTime = 0;
    destination = "page";
    audioWorklet = { addModule: async () => {} };
    async resume() { this.state = "running"; }
    addEventListener() {}
    removeEventListener() {}
    createMediaStreamDestination() { return {}; }
    async decodeAudioData() { return {}; }
    createGain() { return { gain: { value: 1 }, connect(to: unknown) { wires.push([this, to]); } }; }
    createBufferSource() { return { buffer: null, connect() {}, start() { started++; assert.equal(handingOver, 0); } }; }
  }
  define("AudioContext", Context);
  define("AudioWorkletNode", Tap);
  define("fetch", async () => new Response(new ArrayBuffer(8)));
  define("window", { btoa, AudioContext: Context, Capacitor: {
    nativePromise: async (_: string, method: string, o: { stream: string }) => {
      if (method === "info") return { platform: "ios", capabilities: ["systemCall", "speechOut"] };
      frames.push(o.stream);
      if (handingOver) { handingOver--; return { left: 0 }; }
      return { left: 0.4 };
    },
    addListener: () => ({ remove() {} }),
  } });
  resetShellInfoForTests();
  await shellInfo();
  playEarcon("connected");
  for (let i = 0; i < 100 && !started; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(started, 1);
  assert.equal(taps, 1);
  assert.deepEqual(frames, ["saved", "saved", "saved"], "asked until the app takes it, beside the bot's voice");
  assert.ok(wires[0][1] instanceof Tap, "not the page's own output");
});

const idle: CallSnapshot = { inCall: false, isStarting: false, phase: null };
const at = (phase: CallSnapshot["phase"], more: Partial<CallSnapshot> = {}): CallSnapshot => ({ inCall: true, isStarting: false, phase, ...more });

test("a call sounds when it connects, ends, drops or can't start, and at no change of turn", () => {
  assert.equal(earconFor(idle, at("listening")), "connected");
  assert.equal(earconFor({ ...idle, isStarting: true }, at("listening")), "connected");
  assert.equal(earconFor(at("listening"), idle), "ended");
  assert.equal(earconFor(at("listening"), { ...idle, failed: true }), "failed");
  assert.equal(earconFor({ ...idle, isStarting: true }, idle), "failed");
  assert.equal(earconFor(idle, { ...idle, isStarting: true }), null);
  assert.equal(earconFor(at("captured"), at("waiting_llm")), null);
  assert.equal(earconFor(at("speaking_tts"), at("listening")), null);
});

/** A player on a mock clock: each cue with when it began, and when it was faded. */
function timeline(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  const log: string[] = [];
  const player = createEarconPlayer((e) => {
    log.push(`${e} ${now}`);
    return () => log.push(`fade ${now}`);
  });
  const wait = (ms: number) => {
    for (let i = 0; i < ms; i += 100) { now += 100; t.mock.timers.tick(100); }
  };
  player.update(at("listening"));
  log.length = 0;
  return { player, wait, log };
}

test("the working tone rings 1.5 s in, then every 10 s, and fades when the bot speaks", (t) => {
  const { player, wait, log } = timeline(t);
  player.update(at("waiting_llm"));
  wait(8000);
  player.update(at("streaming_text"));
  wait(4000);
  player.update(at("speaking_tts", { botSpeaking: true }));
  wait(20_000);
  player.update(at("listening"));
  wait(20_000);
  assert.deepEqual(log, ["working 1500", "working 11500", "fade 12000"]);
});

test("a quick answer has no tone", (t) => {
  const { player, wait, log } = timeline(t);
  player.update(at("waiting_llm"));
  wait(1400);
  player.update(at("speaking_tts", { botSpeaking: true }));
  wait(20_000);
  assert.deepEqual(log, []);
});

test("the tone comes back when the bot goes quiet in the middle of its answer", (t) => {
  const { player, wait, log } = timeline(t);
  player.update(at("speaking_tts", { botSpeaking: true }));
  wait(3000);
  player.update(at("speaking_tts"));
  wait(12_000);
  player.update(at("speaking_tts", { botSpeaking: true }));
  wait(9000);
  assert.deepEqual(log, ["working 4500", "working 14500", "fade 15000"]);
});

test("the caller speaking fades the tone, which waits for them to finish", (t) => {
  const { player, wait, log } = timeline(t);
  player.update(at("waiting_llm", { heard: "" }));
  wait(1600);
  for (const heard of ["and", "and also", "and also the"]) { player.update(at("waiting_llm", { heard })); wait(1000); }
  player.update(at("waiting_llm", { heard: "" }));
  wait(1000);
  assert.deepEqual(log, ["working 1500", "fade 1600", "working 5100"]);
});

test("a failed turn has no working tone, ringing or to come; the next turn has", (t) => {
  const { player, wait, log } = timeline(t);
  player.update(at("waiting_llm"));
  wait(1600);
  const turnFailed = true;
  player.update(at("waiting_llm", { turnFailed }));
  wait(20_000);
  player.update(at("speaking_tts", { turnFailed, botSpeaking: true }));
  player.update(at("speaking_tts", { turnFailed }));
  wait(20_000);
  player.update(at("listening"));
  player.update(at("waiting_llm"));
  wait(2000);
  assert.deepEqual(log, ["working 1500", "fade 1600", "working 43100"]);
});

test("hanging up stops the tone", (t) => {
  const { player, wait, log } = timeline(t);
  player.update(at("waiting_llm"));
  wait(2000);
  player.update(idle);
  wait(20_000);
  assert.deepEqual(log, ["working 1500", "fade 2000", "ended 2000"]);
});

const call = (more: Partial<VoiceCallControls> = {}) => ({ inCall: true, isStarting: false, conversationPhase: "listening", ...more }) as VoiceCallControls;
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

test("the window running the call plays its sounds; one that shows it, or hands it over, doesn't", async () => {
  const played: string[] = [];
  const stop = connectCallSounds((e) => void played.push(e));
  const s = useVoiceCallControls;
  const take = () => played.splice(0);
  try {
    s.getState().setControls(call({ inCall: false, isStarting: true }));
    await settled();
    s.getState().setControls(call());
    await settled();
    assert.deepEqual(take(), [], "still dialling");
    s.setState({ callConnected: true });
    await settled();
    assert.deepEqual(take(), ["connected"]);

    // Handed to the other window: over here first, then shown.
    s.setState({ callConnected: false });
    s.getState().setControls(call({ inCall: false }));
    s.getState().setRemoteControls(call());
    await settled();
    // And back: the call this window takes over is already on.
    s.getState().setRemoteControls(null);
    s.setState({ resume: { seconds: 40, muted: false, paused: false } });
    await settled();
    s.getState().setControls(call({ inCall: false, isStarting: true }));
    await settled();
    s.setState({ resume: null });
    s.getState().setControls(call());
    await settled();
    s.setState({ callConnected: true });
    await settled();
    assert.deepEqual(take(), []);

    // Called again as a phone call: no end, no new connection. If that can't start, it says so.
    for (const works of [true, false]) {
      s.setState({ movingCall: s.getState().localControls });
      s.setState({ callConnected: false }); // the socket closes first
      await settled();
      s.getState().setControls(null);
      await settled();
      s.setState({ resume: { seconds: 40, muted: false, paused: false } });
      s.getState().requestStart("helper");
      await settled();
      if (works) {
        s.setState({ resume: null });
        s.getState().setControls(call());
        await settled();
      }
      s.getState().clearStartRequest();
      if (works) s.setState({ callConnected: true });
      await settled();
      assert.deepEqual(take(), works ? [] : ["failed"]);
    }
    s.getState().setControls(call());
    s.setState({ callConnected: true });
    await settled();
    take();

    s.setState({ callError: "The call dropped", callConnected: false });
    s.getState().setControls(call({ inCall: false }));
    await settled();
    assert.deepEqual(take(), ["failed"]);

    // Hung up before it connected: nothing to say.
    s.setState({ callError: null });
    s.getState().setControls(call());
    await settled();
    s.getState().setControls(null);
    await settled();
    assert.deepEqual(take(), []);
  } finally {
    stop();
    s.setState({ callError: null, callConnected: false, resume: null });
    s.getState().setControls(null);
  }
});
