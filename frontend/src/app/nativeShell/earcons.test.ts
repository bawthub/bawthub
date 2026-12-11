import assert from "node:assert/strict";
import test from "node:test";
import { chimesEnabled, CHIMES_KEY, DEFAULT_SOUND_SET, setSoundSet, SOUND_SETS, soundSet, createEarconPlayer, earconFor, setChimesEnabled, THINKING_AFTER_MS, type CallSnapshot, type Earcon } from "./earcons";

test("Status chimes: on by default, and the switch is remembered", (t) => {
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
  assert.equal(store.get(CHIMES_KEY), "off");
  assert.equal(chimesEnabled(), false);
  setChimesEnabled(true);
  assert.equal(chimesEnabled(), true);
});

const idle: CallSnapshot = { inCall: false, isStarting: false, phase: null };
const at = (phase: CallSnapshot["phase"]): CallSnapshot => ({ inCall: true, isStarting: false, phase });

test("marks connect, send, your turn and hang-up", () => {
  assert.equal(earconFor(idle, at("listening")), "connected");
  assert.equal(earconFor(at("captured"), at("waiting_llm")), "sent");
  assert.equal(earconFor(at("waiting_llm"), at("streaming_text")), null);
  assert.equal(earconFor(at("speaking_tts"), at("listening")), "yourTurn");
  assert.equal(earconFor(at("listening"), idle), "ended");
});

test("stays quiet for ordinary changes", () => {
  assert.equal(earconFor(at("listening"), at("listening")), null);
  assert.equal(earconFor(at("listening"), at("captured")), null);
  assert.equal(earconFor(at("review"), at("listening")), null);
  assert.equal(earconFor(idle, { ...idle, isStarting: true }), null);
});

test("a call that never connects sounds a failure", () => {
  assert.equal(earconFor({ ...idle, isStarting: true }, idle), "failed");
  assert.equal(earconFor({ ...idle, isStarting: true }, at("listening")), "connected");
});

test("ticks while the bot thinks, and stops when it answers", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const played: Earcon[] = [];
  const player = createEarconPlayer((e) => played.push(e));
  player.update(at("listening"));
  player.update(at("waiting_llm"));
  t.mock.timers.tick(THINKING_AFTER_MS);
  t.mock.timers.tick(THINKING_AFTER_MS);
  player.update(at("speaking_tts"));
  t.mock.timers.tick(THINKING_AFTER_MS * 3);
  assert.deepEqual(played, ["connected", "sent", "thinking", "thinking"]);
  player.stop();
});

test("sound sets: soft chimes by default, a saved choice wins, unknown ids fall back", () => {
  const store = new Map<string, string>();
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
  });
  try {
    assert.equal(soundSet().id, "chimes");
    setSoundSet("material");
    assert.equal(soundSet().id, "material");
    setSoundSet("gone");
    assert.equal(soundSet(), DEFAULT_SOUND_SET);
    assert.equal(new Set(SOUND_SETS.map((s) => s.id)).size, SOUND_SETS.length);
  } finally {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: original });
  }
});
