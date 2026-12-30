/** For tests: the shipped audio player, with only its browser host replaced. */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../public/audio-output-processor.js", import.meta.url), "utf8");

interface Player {
  port: { onmessage: (e: { data: object }) => void };
  process: (inputs: unknown[], outputs: Float32Array[][]) => boolean;
}

export function shippedPlayer(onMessage: (data: { playedSamples?: number }) => void, sampleRate = 48_000): Player {
  let Ctor!: new (o: object) => Player;
  runInNewContext(source, {
    sampleRate, currentFrame: 0,
    AudioWorkletProcessor: class { port = { onmessage: null, postMessage: onMessage }; },
    registerProcessor: (_: string, c: typeof Ctor) => { Ctor = c; },
  });
  return new Ctor({ processorOptions: { initialBufferMs: 400, reportPlayed: true } });
}
