/**
 * TASK-3798: whether the open microphone delivers any sound.
 *
 * A mic that is off, muted on the device or picked by mistake sends exact
 * zeros while everything else looks fine. But a phone's echo canceller also
 * sends exact zeros whenever nobody talks (TASK-4142), so a mic that was heard
 * is only reported when the device says it stopped.
 */
import { create } from "zustand";

export type MicSignal = "waiting" | "sound" | "silent";

/** Anything above this is a working mic; one 16-bit step is 3e-5. */
const ZERO = 1e-5;
/** A mic never heard, or one the device muted or ended, is reported after this long without sound. */
const SILENT_MS = 10_000;
const SAMPLE_MS = 250;

/** The mic a call or a mic test has open now; `label` is null when none is. */
export const useOpenMic = create<{ label: string | null; signal: MicSignal }>(() => ({ label: null, signal: "waiting" }));

export interface SignalWatch {
  signal: MicSignal;
  heard: boolean;
  zeroSince: number;
}

export const newSignalWatch = (now: number): SignalWatch => ({ signal: "waiting", heard: false, zeroSince: now });

/** `delivering`: the device says the mic is open and not muted. */
export function watchSignal(watch: SignalWatch, peak: number, now: number, delivering: boolean): SignalWatch {
  if (peak > ZERO || (watch.heard && delivering)) return { signal: "sound", heard: true, zeroSince: now };
  return now - watch.zeroSince >= SILENT_MS ? { ...watch, signal: "silent" } : watch;
}

export interface MicMeter {
  /** Report the mic now behind the meter; its signal is judged afresh. */
  opened(track: MediaStreamTrack | undefined): void;
  /** The mic's level now, 0–1. */
  level(): number;
  stop(): void;
}

let current: object | null = null;

/** Listen to `node` and publish its mic in `useOpenMic`. */
export function startMicMeter(audioContext: AudioContext, node: AudioNode): MicMeter {
  const me = current = {};
  const analyser = typeof audioContext.createAnalyser === "function" ? audioContext.createAnalyser() : null;
  if (analyser) {
    analyser.fftSize = 2048;
    node.connect(analyser);
  }
  const samples = new Float32Array(2048);
  const read = () => { analyser?.getFloatTimeDomainData(samples); };
  let watch = newSignalWatch(performance.now());
  let mic: MediaStreamTrack | undefined;

  const sample = () => {
    // A context that isn't running delivers nothing to judge.
    if (audioContext.state !== "running") { watch = { ...watch, zeroSince: performance.now() }; return; }
    read();
    let peak = 0;
    for (const v of samples) peak = Math.max(peak, Math.abs(v));
    watch = watchSignal(watch, peak, performance.now(), mic?.readyState === "live" && !mic.muted);
    if (current === me && useOpenMic.getState().signal !== watch.signal) useOpenMic.setState({ signal: watch.signal });
  };
  const timer = analyser ? setInterval(sample, SAMPLE_MS) : undefined;

  return {
    opened(track) {
      mic = track;
      watch = newSignalWatch(performance.now());
      if (current === me) useOpenMic.setState({ label: track?.label ?? "", signal: watch.signal });
    },
    level() {
      read();
      let sum = 0;
      for (const v of samples) sum += v * v;
      return Math.min(1, Math.sqrt(sum / samples.length) * 4);
    },
    stop() {
      clearInterval(timer);
      try { analyser?.disconnect(); } catch { /* already detached */ }
      // A newer mic may have taken over already.
      if (current !== me) return;
      current = null;
      useOpenMic.setState({ label: null, signal: "waiting" });
    },
  };
}
