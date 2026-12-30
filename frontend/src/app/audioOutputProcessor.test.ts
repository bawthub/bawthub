import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

// Execute the actual shipped worklet, with only its browser host replaced.
const source = readFileSync(new URL("../../public/audio-output-processor.js", import.meta.url), "utf8");
interface Processor {
  port: { onmessage: (event: { data: object }) => void; postMessage: (message: { gapMs?: number }) => void };
  process: (inputs: unknown[], outputs: Float32Array[][]) => boolean;
  started: boolean;
  partialBufferSamples: number;
  maxBufferSamples: number;
  currentSamples: () => number;
  actualAudioPlayed: number;
}
function createProcessor(rate = 48000, processorOptions?: object) {
  let ProcessorClass!: new (options?: object) => Processor;
  runInNewContext(source, {
    sampleRate: rate, currentFrame: 0,
    AudioWorkletProcessor: class { port = { onmessage: null, postMessage() {} }; },
    registerProcessor: (_name: string, ctor: typeof ProcessorClass) => { ProcessorClass = ctor; },
  });
  const processor = new ProcessorClass(processorOptions && { processorOptions });
  const push = (length: number, value = 0.5) => processor.port.onmessage({
    data: { type: "audio", frame: new Float32Array(length).fill(value), micDuration: 0 },
  });
  const render = () => {
    const output = new Float32Array(128);
    assert.equal(processor.process([], [[output]]), true);
    return output;
  };
  const drain = () => {
    for (let i = 0; processor.currentSamples() && i < 2000; i++) render();
    assert.equal(processor.currentSamples(), 0, "all queued samples must eventually drain");
  };
  return { processor, push, render, drain };
}

for (const extra of [0, 17]) {
  test(`speech exhaustion re-arms buffering and fades to zero (${extra ? "partial" : "exact"} quantum)`, () => {
    const { processor, push, render, drain } = createProcessor();
    push(11520 + extra); // 240ms, with or without a partial final render quantum.
    let last!: Float32Array;
    while (processor.currentSamples()) last = render();
    assert.equal(processor.started, false, "empty audio must not leave playback armed");
    assert.equal(last[extra ? extra - 1 : 127], 0, "end of signal must fade to zero");
    push(1920); // One new 40ms packet must not escape before its siblings arrive.
    assert.equal(render().some((sample) => sample !== 0), false);
    assert.equal(processor.currentSamples(), 1920);
    push(9600);
    drain();
    assert.ok(Math.abs(processor.actualAudioPlayed - (23040 + extra) / 48000) < 1e-10);
  });
}

test("short isolated replies and final tails drain without waiting for another utterance", () => {
  const { processor, push, render, drain } = createProcessor();
  push(1920);
  assert.equal(render().some((sample) => sample !== 0), false);
  drain();
  assert.ok(Math.abs(processor.actualAudioPlayed - 0.04) < 1e-10);
  for (let i = 0; i < 1000; i++) render();
  push(1920);
  assert.equal(render().some((sample) => sample !== 0), false, "idle time cannot spend the next packet's buffer wait");
  drain();
  assert.ok(Math.abs(processor.actualAudioPlayed - 0.08) < 1e-10);
});

test("silence padding re-arms buffering without increasing the jitter allowance", () => {
  const { processor, push, drain } = createProcessor();
  const initialPartial = processor.partialBufferSamples;
  push(11537, 0);
  drain();
  assert.equal(processor.started, false);
  assert.equal(processor.partialBufferSamples, initialPartial);
});

test("continuous speech preserves every sample without restarting at packet boundaries", () => {
  const { processor, push, render, drain } = createProcessor();
  push(11520);
  while (processor.actualAudioPlayed === 0) render();
  for (let i = 0; i < 60; i++) {
    push(128, 0.25);
    assert.ok(render().every((sample) => sample === 0.5));
  }
  drain();
  assert.ok(Math.abs(processor.actualAudioPlayed - 19200 / 48000) < 1e-10);
});

test("reset discards buffered speech and its pending short-tail deadline", () => {
  const { processor, push, render } = createProcessor();
  push(1920);
  for (let i = 0; i < 20; i++) render();
  processor.port.onmessage({ data: { type: "reset" } });
  for (let i = 0; i < 200; i++) assert.ok(render().every((sample) => sample === 0));
  assert.equal(processor.actualAudioPlayed, 0);
  push(1920);
  assert.ok(render().every((sample) => sample === 0));
});

for (const rate of [24000, 44100, 48000]) {
  test(`short-tail wait is bounded in audio time at ${rate}Hz`, () => {
    const { push, render, processor } = createProcessor(rate);
    push(Math.round(rate * 0.04));
    let quanta = 0;
    while (processor.currentSamples() && quanta < rate / 128) { render(); quanta++; }
    assert.equal(processor.currentSamples(), 0);
    assert.ok(quanta * 128 / rate < 0.4, "40ms tail should finish within 400ms");
  });
}

test("a call's first packet waits for the rest instead of playing alone (TASK-4083)", () => {
  const { processor, push, render, drain } = createProcessor(48000, { initialBufferMs: 400, firstWaitMs: 1200 });
  const gaps: number[] = [];
  processor.port.postMessage = ({ gapMs }) => { if (gapMs !== undefined) gaps.push(gapMs); };
  const silentFor = (ms: number) => { for (let i = 0; i < (ms * 48) / 128; i++) assert.ok(render().every((s) => s === 0)); };
  push(1920); // 40 ms, then nothing for a second, as every iPhone call logged
  silentFor(1010);
  push(48000);
  drain();
  assert.deepEqual(gaps, []);
  // Later scraps, like a reply's tail, keep the short wait.
  push(1920);
  let quanta = 0;
  while (processor.currentSamples()) { render(); quanta++; }
  assert.ok((quanta * 128) / 48 < 600, `${(quanta * 128) / 48} ms`);
});

test("a call's first packet still plays when nothing follows it", () => {
  const { processor, push, render } = createProcessor(48000, { initialBufferMs: 400, firstWaitMs: 1200 });
  push(1920);
  let quanta = 0;
  while (processor.currentSamples() && quanta < 1000) { render(); quanta++; }
  assert.ok((quanta * 128) / 48 < 1350, `${(quanta * 128) / 48} ms`);
});

test("a call holds a lone first word for the rest, also when a reply goes on after a pause (TASK-4083)", () => {
  const { processor, push, render, drain } = createProcessor(48000, { initialBufferMs: 400, firstWaitMs: 1200 });
  const quietFor = (ms: number) => { for (let i = 0; i < (ms * 48) / 128; i++) assert.ok(render().every((s) => s === 0)); };
  for (let part = 0; part < 2; part++) {
    push(21120); // 440 ms: one word, over the usual 400 ms start
    quietFor(1000);
    push(48000);
    let heard = false;
    while (processor.currentSamples()) {
      const sound = render().some((s) => s !== 0);
      assert.ok(sound || !heard || !processor.currentSamples(), "no silence inside the line");
      heard ||= sound;
    }
    drain();
    quietFor(9000); // the bot works
  }
});

test("a call's one-word reply starts at once when it is complete", () => {
  const { processor, push, render } = createProcessor(48000, { initialBufferMs: 400, firstWaitMs: 1200 });
  const msToEnd = () => { let quanta = 0; while (processor.currentSamples() && quanta < 2000) { render(); quanta++; } return (quanta * 128) / 48; };
  const complete = () => processor.port.onmessage({ data: { type: "complete" } });
  complete(); // for a reply already played out: the next one still waits
  push(21120);
  assert.ok(msToEnd() > 1500);
  for (let i = 0; i < 400; i++) render();
  push(21120);
  complete();
  const ms = msToEnd();
  assert.ok(ms < 440 + 60, `${ms} ms`);
});

test("chat start buffer holds a one-word first chunk until the next chunk arrives (TASK-2949)", () => {
  const { processor, push, render, drain } = createProcessor(48000, { initialBufferMs: 600 });
  push(14400); // 300 ms: one word. The 240 ms call default would start here.
  for (let i = 0; i < 200; i++) assert.equal(render().some((s) => s !== 0), false); // 533 ms later
  push(48000); // the rest of the reply lands
  let gap = false;
  let played = false;
  while (processor.currentSamples()) {
    const out = render();
    const sound = out.some((s) => s !== 0);
    if (played && !sound && processor.currentSamples()) gap = true;
    played ||= sound;
  }
  assert.equal(gap, false, "the reply must play through without a mid-reply silence");
  drain();
});

test("a long stall trims the queue once and leaves the limit as configured", () => {
  const { processor, push } = createProcessor(48000, { maxBufferMs: 30_000 });
  const limit = processor.maxBufferSamples;
  assert.equal(limit, 30 * 48000);
  for (let i = 0; i < 40; i++) push(48000); // 40 s queued while nothing plays
  assert.equal(processor.maxBufferSamples, limit);
  // The overflow trims the queue once; what arrives after it is all kept.
  assert.ok(processor.currentSamples() > 9 * 48000, `kept ${processor.currentSamples() / 48000}s`);
});

test("a voice that breaks off and goes on reports the length of the break; the next reply does not (TASK-4083)", () => {
  const { processor, push, render, drain } = createProcessor();
  const gaps: number[] = [];
  processor.port.postMessage = ({ gapMs }) => { if (gapMs !== undefined) gaps.push(gapMs); };
  const seconds = (n: number) => { for (let i = 0; i < (n * 48000) / 128; i++) render(); };
  push(48000);
  drain();
  seconds(1);
  push(48000);
  drain();
  assert.equal(gaps.length, 1);
  assert.ok(gaps[0]! >= 1000 && gaps[0]! < 1300, `${gaps[0]} ms`);
  seconds(8);
  push(48000);
  drain();
  assert.equal(gaps.length, 1);
});
