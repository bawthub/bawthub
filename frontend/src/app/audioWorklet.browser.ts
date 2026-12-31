/** TASK-4972: a reply plays with the audio thread and, at a plain http:// network address, without it. */
import { getAudioWorkletNode } from "./audioWorklet";

const SECONDS = 1;

async function play() {
  const context = new AudioContext();
  try {
    await context.resume();
    const node = await getAudioWorkletNode(context, "audio-output-processor", {
      processorOptions: { maxBufferMs: 600_000, initialBufferMs: 600, reportPlayed: true },
    });
    const analyser = context.createAnalyser();
    node.connect(analyser);
    // As chat replies are played, through a media stream rather than the speakers.
    node.connect(context.createMediaStreamDestination());
    let played = 0;
    let loudest = 0;
    const heard = new Float32Array(analyser.fftSize);
    const meter = setInterval(() => {
      analyser.getFloatTimeDomainData(heard);
      for (const sample of heard) loudest = Math.max(loudest, Math.abs(sample));
    }, 20);
    const drained = new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), 8_000);
      node.port.onmessage = ({ data }: MessageEvent<{ playedSamples?: number; drained?: boolean }>) => {
        if (data.playedSamples) played = data.playedSamples;
        if (data.drained) setTimeout(() => resolve(true), 100);
      };
    });
    const total = context.sampleRate * SECONDS;
    const frame = Math.round(context.sampleRate * 0.04);
    for (let at = 0; at < total; at += frame) {
      const samples = new Float32Array(Math.min(frame, total - at));
      for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * 440 * (at + i)) / context.sampleRate);
      node.port.postMessage({ frame: samples, type: "audio", micDuration: 0 });
    }
    const finished = await drained;
    const peak = loudest;
    const playedAll = played === total;
    // A stop empties it at once.
    node.port.postMessage({ frame: new Float32Array(total).fill(0.5), type: "audio", micDuration: 0 });
    node.port.postMessage({ type: "reset" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    loudest = 0;
    await new Promise((resolve) => setTimeout(resolve, 900));
    clearInterval(meter);
    return { finished, playedAll, asLoud: Math.abs(peak - 0.5) < 0.02, stops: loudest === 0 };
  } finally {
    await context.close();
  }
}

export async function verifyReplyPlayer() {
  // Sound needs a click first; on a cover of its own, so nothing under it opens.
  const cover = document.createElement("div");
  cover.style.cssText = "position:fixed;inset:0;z-index:2147483647";
  document.body.append(cover);
  await (window as unknown as { __tap: (x: number, y: number) => Promise<void> }).__tap(20, 20);
  cover.remove();
  return { checks: { ...await play(), rightPlayer: isSecureContext === ("audioWorklet" in BaseAudioContext.prototype) } };
}
