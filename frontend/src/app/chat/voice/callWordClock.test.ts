import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { CallWordClock } from "./callWordClock";

const RATE = 48_000;
const source = readFileSync(new URL("../../../../public/audio-output-processor.js", import.meta.url), "utf8");

interface Worklet {
  port: { onmessage: (e: { data: object }) => void };
  process: (i: unknown[], o: Float32Array[][]) => boolean;
}
/** The shipped player, with its messages handed to `onMessage`. */
function player(onMessage: (data: { playedSamples?: number }) => void): Worklet {
  let Ctor!: new (o: object) => Worklet;
  runInNewContext(source, {
    sampleRate: RATE, currentFrame: 0,
    AudioWorkletProcessor: class { port = { onmessage: null, postMessage: onMessage }; },
    registerProcessor: (_: string, c: typeof Ctor) => { Ctor = c; },
  });
  return new Ctor({ processorOptions: { initialBufferMs: 400, reportPlayed: true } });
}

/** Plays a reply as the server paces it: 80 ms packets sent 320 ms ahead,
 *  a word every 400 ms sent with its audio, and a tool pause halfway. `delay(t)` is the network's.
 *  Returns how far each word showed ahead of its sound, in ms; `before` is
 *  the old way: sent at its start time and shown on arrival. */
function call(delay: (sentAt: number) => number): { now: number[]; before: number[] } {
  const PACKET = 0.08, PAUSE_AT = 4, PAUSE = 3, LENGTH = 8;
  const wall = (at: number) => at + (at >= PAUSE_AT ? PAUSE : 0);
  type Event = { t: number; run: () => void };
  const events: Event[] = [];
  let lastArrival = 0;
  const arrive = (sentAt: number, run: () => void) => {
    lastArrival = Math.max(lastArrival, sentAt + delay(sentAt)); // one socket: in order
    events.push({ t: lastArrival, run });
  };
  let t = 0;
  const shown: number[] = [], arrived: number[] = [], heard: number[] = [];
  const clock = new CallWordClock({ onWord: () => { shown.push(t); } });
  const worklet = player((m) => { if (typeof m.playedSamples === "number") clock.played(m.playedSamples / RATE); });
  const sends: { at: number; run: () => void }[] = [];
  let sample = 0;
  for (let i = 0; i * PACKET < LENGTH - 1e-9; i++) {
    const at = i * PACKET;
    sends.push({ at: Math.max(wall(at) - 0.32, at >= PAUSE_AT ? PAUSE_AT + PAUSE : 0), run: () => {
      // Each sample carries its own place in the stream, so the output says what plays.
      const frame = Float32Array.from({ length: PACKET * RATE }, () => ++sample);
      worklet.port.onmessage({ data: { type: "audio", frame, micDuration: 0 } });
      clock.frame(PACKET, false);
    } });
  }
  const words: number[] = [];
  for (let at = 0.2; at < LENGTH; at += 0.4) {
    words.push(at);
    sends.push({ at: Math.max(wall(at) - 0.32, at >= PAUSE_AT ? PAUSE_AT + PAUSE : 0), run: () => clock.add("w", at) });
    sends.push({ at: wall(at), run: () => { arrived.push(t); } });
  }
  sends.sort((a, b) => a.at - b.at).forEach((s) => arrive(s.at, s.run));
  arrive(wall(LENGTH), () => clock.end());
  while (t < 15) {
    while (events.length && events[0]!.t <= t) events.shift()!.run();
    const out = new Float32Array(128);
    worklet.process([], [[out]]);
    const reached = Math.max(...out) / RATE;
    while (heard.length < words.length && reached >= words[heard.length]!) heard.push(t);
    t += 128 / RATE;
  }
  assert.equal(shown.length, words.length, "every word shows");
  assert.equal(heard.length, words.length, "every word is heard");
  const ahead = (at: number[]) => at.map((s, i) => Math.round((heard[i]! - s) * 1000));
  return { now: ahead(shown), before: ahead(arrived) };
}

const range = (v: number[]) => `${Math.min(...v)}..${Math.max(...v)} ms ahead`;
for (const [name, delay] of [
  ["a steady network", () => 0.03],
  ["500 ms of added audio delay from 2 s in", (at: number) => (at < 2 ? 0.03 : 0.53)],
  ["a 900 ms stall that recovers", (at: number) => (at > 2 && at < 2.9 ? 2.93 - at : 0.03)],
] as [string, (at: number) => number][]) {
  test(`words show with their sound through a tool pause: ${name}`, (t: TestContext) => {
    const { now, before } = call(delay);
    t.diagnostic(`before ${range(before)}; now ${range(now)}`);
    for (const ms of now) assert.ok(Math.abs(ms) <= 50, `word off by ${ms} ms (${now})`);
  });
}

function make(host: Partial<ConstructorParameters<typeof CallWordClock>[0]> = {}) {
  const shown: string[] = [];
  return { shown, clock: new CallWordClock({ onWord: (w) => shown.push(w), ...host }) };
}

test("cutting the reply off never shows the words not yet heard", () => {
  const { shown, clock } = make();
  clock.frame(1, false);
  clock.add("heard", 0.1);
  clock.add("unheard", 0.8);
  clock.played(0.5);
  clock.clear();
  clock.played(1);
  assert.deepEqual(shown, ["heard"]);
  clock.add("next", 1.2);
  clock.frame(1, false);
  assert.deepEqual(shown, ["heard"]);
  clock.played(1.3);
  assert.deepEqual(shown, ["heard", "next"]);
});

test("a reply counts as heard until its last sound has played, not until it is sent", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const heard: boolean[] = [];
  const { shown, clock } = make({ onHeard: (h) => heard.push(h), outputLatency: () => 0.2 });
  clock.frame(3, false);
  clock.add("first", 0.5);
  clock.add("last", 2);
  clock.played(0.6);
  t.mock.timers.tick(250);
  clock.end(); // the server is done; 2.4 s still wait in the player
  assert.deepEqual(heard, [true]);
  clock.played(2.1);
  t.mock.timers.tick(250);
  assert.deepEqual([shown, heard], [["first", "last"], [true]]);
  clock.played(3);
  t.mock.timers.tick(150);
  assert.deepEqual(heard, [true]);
  t.mock.timers.tick(60);
  assert.deepEqual(heard, [true, false]);
});

test("a reply shorter than the headset's delay still stops counting as heard", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const heard: boolean[] = [];
  const { clock } = make({ onHeard: (h) => heard.push(h), outputLatency: () => 0.5 });
  clock.frame(0.3, false);
  clock.add("Yes.", 0.1);
  clock.end();
  clock.played(0.15);
  clock.played(0.3); // all played before the word reached the ear
  t.mock.timers.tick(600);
  assert.deepEqual(heard, [true, false]);
});

test("words and the reply's end keep their order when timers due together fire the wrong way round", (t) => {
  const timers: (() => void)[] = [];
  t.mock.method(globalThis, "setTimeout", ((fn: () => void) => { timers.push(fn); return timers.length; }) as never);
  t.mock.method(globalThis, "clearTimeout", (() => {}) as never);
  const seen: string[] = [];
  const clock = new CallWordClock({ onWord: (w) => seen.push(w), onHeard: (h) => seen.push(String(h)), outputLatency: () => 0.5 });
  clock.frame(0.3, false);
  clock.add("one", 0.1);
  clock.add("two", 0.2);
  clock.end();
  clock.played(0.3);
  assert.equal(timers.length, 3);
  timers.reverse().forEach((fire) => fire());
  assert.deepEqual(seen, ["true", "one", "two", "false"]);
});

test("a cut-off reply stops counting as heard at once", () => {
  const heard: boolean[] = [];
  const { clock } = make({ onHeard: (h) => heard.push(h) });
  clock.frame(3, false);
  clock.add("word", 0.5);
  clock.played(1);
  clock.clear();
  assert.deepEqual(heard, [true, false]);
});

test("a word without a place in the audio shows at once", () => {
  const { shown, clock } = make();
  clock.add("now");
  assert.deepEqual(shown, ["now"]);
});

test("a word placed past the reply's last sound shows when the reply ends", () => {
  const { shown, clock } = make();
  clock.frame(1, false);
  clock.add("last", 1.2);
  clock.played(1);
  assert.deepEqual(shown, []);
  clock.end();
  assert.deepEqual(shown, ["last"]);
});

test("a slow headset holds the word back by its delay", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { shown, clock } = make({ outputLatency: () => 0.2 });
  clock.frame(1, false);
  clock.add("late", 0.5);
  clock.played(0.6);
  t.mock.timers.tick(150);
  assert.deepEqual(shown, []);
  t.mock.timers.tick(60);
  assert.deepEqual(shown, ["late"]);
});

test("the bot counts as speaking only while its audio plays, so not in a pause mid-reply", () => {
  const speaking: boolean[] = [];
  const { clock } = make({ onSpeaking: (s) => speaking.push(s) });
  clock.frame(1, false);
  clock.add("Checking.", 0.2);
  clock.played(0.6);
  assert.deepEqual(speaking, [true]);
  clock.played(1);
  assert.deepEqual(speaking, [true, false]);
  // Audio after a cut is dropped unplayed; it still counts as decoded.
  clock.frame(1, true);
  assert.deepEqual(speaking, [true, false]);
  clock.frame(1, false);
  assert.deepEqual(speaking, [true, false, true]);
  clock.played(2);
  assert.deepEqual(speaking, [true, false, true, false]);
});

test("TASK-4199: after a reconnect the server counts from zero again, and words still land with their sound", () => {
  const { shown, clock } = make();
  clock.frame(3, false);
  clock.add("before", 2.5);
  clock.end();
  clock.played(1);
  clock.newStream();
  clock.clear();
  clock.add("after", 0.5);
  clock.frame(1, false);
  clock.played(3.4);
  assert.deepEqual(shown, []);
  clock.played(3.5);
  assert.deepEqual(shown, ["after"]);
});

test("TASK-4301: words count as heard once their audio is here, even if it has yet to play", () => {
  const { clock } = make();
  assert.equal(clock.heardWords(), 0);
  clock.add("one", 0, 0.4);
  assert.equal(clock.heardWords(), 0, "the first word starts at zero, and none of its audio is here");
  clock.add("two words", 0.5, 0.98); // short, and all here
  clock.add("cut", 0.99, 1.3);
  clock.add("later", 1.6, 1.8);
  clock.frame(1, false);
  clock.played(0.2);
  clock.end(true); // the connection dropped
  assert.equal(clock.heardWords(), 3);
  clock.end(); // the server had sent it all
  assert.equal(clock.heardWords(), 5);
});

test("TASK-4301: a word cut partway is not heard, however short it is", () => {
  const { clock } = make();
  clock.add("no", 0.6, 0.66);
  clock.frame(0.62, false);
  assert.equal(clock.heardWords(), 0);
  clock.frame(0.04, false); // the rest of it, summed from frames
  assert.equal(clock.heardWords(), 1);
});

test("TASK-4301: a reply the caller cut off has no count, until the next one", () => {
  const { clock } = make();
  clock.frame(1, false);
  clock.add("one", 0.1);
  clock.cut();
  clock.add("late", 0.2);
  assert.equal(clock.heardWords(), null);
  clock.clear();
  assert.equal(clock.heardWords(), 0);
  clock.newStream();
  clock.add("next", 0, 0.3);
  assert.equal(clock.heardWords(), 0, "counted from the new connection's own audio");
  clock.frame(1, false);
  assert.equal(clock.heardWords(), 1);
});
