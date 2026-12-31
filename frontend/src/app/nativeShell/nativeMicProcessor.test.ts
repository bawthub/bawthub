import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

// Execute the actual shipped worklet, with only its browser host replaced.
const source = readFileSync(new URL("../../../public/native-mic-processor.js", import.meta.url), "utf8");
const RATE = 48000, FRAME = RATE * 0.08;
interface Processor {
  port: { onmessage: (event: { data: { samples: Float32Array; early: boolean } }) => void };
  process: (inputs: unknown[], outputs: Float32Array[][]) => boolean;
}

function mic() {
  let ProcessorClass!: new () => Processor;
  runInNewContext(source, {
    sampleRate: RATE,
    AudioWorkletProcessor: class { port = { onmessage: null }; },
    registerProcessor: (_: string, ctor: typeof ProcessorClass) => { ProcessorClass = ctor; },
  });
  const processor = new ProcessorClass();
  return {
    push: (level: number, early = false) => processor.port.onmessage({ data: { samples: new Float32Array(FRAME).fill(level), early } }),
    /** The level of each 80 ms the page then plays. */
    play: (frames: number) => Array.from({ length: frames }, () => {
      let last = 0;
      for (let i = 0; i < FRAME / 128; i++) {
        const out = new Float32Array(128);
        processor.process([], [[out]]);
        last = Math.round(out[127] * 100) / 100;
      }
      return last;
    }),
  };
}

test("sound queued while the page's audio was stopped doesn't put the rest of the call behind (TASK-4536)", () => {
  const { push, play } = mic();
  for (let i = 0; i < 50; i++) push(0.002);
  push(0.5);
  assert.ok(play(4).includes(0.5), "heard within 0.32 s");
});

test("words said before the page's audio ran are all kept, in order, with the start of each", () => {
  const { push, play } = mic();
  for (const level of [0, 0, 0, 0.2, 0.3, 0, 0, 0, 0.4, 0.5]) push(level);
  assert.deepEqual(play(6), [0, 0.2, 0.3, 0, 0.4, 0.5]);
});

test("a mic that keeps up is played as it came, pauses too", () => {
  const { push, play } = mic();
  const said = [0, 0, 0.2, 0, 0, 0, 0.3, 0];
  assert.deepEqual(said.flatMap((level) => { push(level); return play(1); }), said);
});

test("TASK-4805: talking straight through a slow start loses none of it, nor what follows; later a stall is still cut", () => {
  const { push, play } = mic();
  const words = (from: number, count: number) => Array.from({ length: count }, (_, i) => Math.round((0.1 + ((from + i) % 80) / 100) * 100) / 100);
  const before = words(0, 40), after = words(40, 20);
  for (const level of before) push(level, true);
  const heard = after.flatMap((level) => { push(level); return play(1); });
  assert.deepEqual([...heard, ...play(40)], [...before, ...after]);
  for (const level of [0, ...words(0, 40)]) push(level);
  assert.equal(play(1)[0], words(0, 40)[28], "only the last second");
});
