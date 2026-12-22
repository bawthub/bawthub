/**
 * TASK-3798: whether the open microphone delivers any sound.
 *
 * A mic that is off, muted on the device or picked by mistake sends exact
 * zeros while everything else looks fine. Real mics always send a little
 * noise, so a quiet room never counts as silence here.
 */
import { create } from "zustand";

export type MicSignal = "waiting" | "sound" | "silent";

/** Anything above this is a working mic; one 16-bit step is 3e-5. */
const ZERO = 1e-5;
/** A mic that has never been heard is reported after this long. */
const NEVER_HEARD_MS = 4_000;
/** One that worked may send zeros in a pause (its own noise gate), so it gets longer. */
const WENT_QUIET_MS = 15_000;
const SAMPLE_MS = 250;

/** The mic a call or a mic test has open now; `label` is null when none is. */
export const useOpenMic = create<{ label: string | null; signal: MicSignal }>(() => ({ label: null, signal: "waiting" }));

export interface SignalWatch {
  signal: MicSignal;
  heard: boolean;
  zeroSince: number;
}

export const newSignalWatch = (now: number): SignalWatch => ({ signal: "waiting", heard: false, zeroSince: now });

export function watchSignal(watch: SignalWatch, peak: number, now: number): SignalWatch {
  if (peak > ZERO) return { signal: "sound", heard: true, zeroSince: now };
  const limit = watch.heard ? WENT_QUIET_MS : NEVER_HEARD_MS;
  return now - watch.zeroSince >= limit ? { ...watch, signal: "silent" } : watch;
}

export interface MicMeter {
  /** Report the mic now behind the meter; its signal is judged afresh. */
  opened(label: string): void;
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

  const sample = () => {
    // A context that isn't running delivers nothing to judge.
    if (audioContext.state !== "running") { watch = { ...watch, zeroSince: performance.now() }; return; }
    read();
    let peak = 0;
    for (const v of samples) peak = Math.max(peak, Math.abs(v));
    watch = watchSignal(watch, peak, performance.now());
    if (current === me && useOpenMic.getState().signal !== watch.signal) useOpenMic.setState({ signal: watch.signal });
  };
  const timer = analyser ? setInterval(sample, SAMPLE_MS) : undefined;

  return {
    opened(label) {
      watch = newSignalWatch(performance.now());
      if (current === me) useOpenMic.setState({ label, signal: watch.signal });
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
