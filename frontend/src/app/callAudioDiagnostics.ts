/**
 * TASK-2884: call-audio diagnostics. A call's reply audio is generated on the
 * server but not heard on some Android devices; this reports what the client's
 * audio graph is doing to the existing /api/clog ring buffer: at setup, on
 * every AudioContext state change, at the end, and in between only while
 * something looks silent that shouldn't be, or the voice broke off and went on.
 */

import { speakerName } from "./audioDevices";

const CHECK_EVERY_MS = 3000;

export interface CallAudioDiagnostics {
  /** A decoded reply frame left the decoder; `toAvatar` when the avatar took it. */
  frameDecoded(frame: Float32Array, toAvatar: boolean): void;
  /** Status message from the output worklet. */
  workletStatus(data: unknown): void;
  /** A one-off fact about the call (e.g. which mic it chose). */
  note(fields: Record<string, unknown>): void;
  stop(): void;
}

interface Graph {
  audioContext: AudioContext;
  outputGain: GainNode;
  outputAnalyser: AnalyserNode;
  mobileOptimized: boolean;
  /** The microphone side: recorder context, track and encoded seconds. */
  mic?: () => unknown;
  /** TASK-2951: the mic meter's analyser, so a silent capture shows as input level 0. */
  micAnalyser?: () => AnalyserNode | null | undefined;
}

function post(text: string, tag = "callaudio"): void {
  try {
    void fetch("/api/clog", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ua: navigator.userAgent,
        entries: [{ ts: Date.now(), level: "info", url: window.location.pathname, text: `[${tag}] ${text}` }],
      }),
      keepalive: true,
    }).catch(() => undefined);
  } catch { /* diagnostics never break the call */ }
}

/** TASK-2947: one spoken-reply playback fact (autoplay refusal, context
 * state), so a reply that stays silent can be explained afterwards. */
export function speakAudioNote(fields: Record<string, unknown>): void {
  try {
    post(JSON.stringify({ visibility: typeof document === "undefined" ? null : document.visibilityState, ...fields }), "speakaudio");
  } catch { /* never breaks playback */ }
}

/** TASK-2951: one phone-app call-route fact (route, routes, a selection and its result). */
export function callRouteNote(fields: Record<string, unknown>): void {
  try {
    post(JSON.stringify(fields), "callroute");
  } catch { /* never breaks the call */ }
}

/** TASK-2951: who ended a call (a button, the phone, the notification), logged as it happens. */
export function callStopNote(by: string, fields: Record<string, unknown> = {}): void {
  try {
    post(JSON.stringify({ by, ...fields }), "callstop");
  } catch { /* never breaks the call */ }
}

/** TASK-3100: what started a call (a call nobody tapped must be traceable). */
export function callStartNote(by: string, fields: Record<string, unknown> = {}): void {
  try {
    post(JSON.stringify({ by, path: location.pathname, visibility: document.visibilityState, ...fields }), "callstart");
  } catch { /* never breaks the call */ }
}

/** TASK-3461: the call's realtime socket state while it opens (stuck, retried, open). */
export function callSocketNote(fields: Record<string, unknown>): void {
  try {
    post(JSON.stringify({ visibility: document.visibilityState, ...fields }), "callws");
  } catch { /* never breaks the call */ }
}

/** TASK-3248: the app shell resized to the visual viewport (keyboard handling),
 * so a page left shorter than the screen can be traced afterwards. */
export function shellViewportNote(fields: Record<string, unknown>): void {
  try {
    post(JSON.stringify({ path: location.pathname, visibility: document.visibilityState, ...fields }), "shellvv");
  } catch { /* never breaks layout */ }
}

/** TASK-2951: why the assistant sheet's speech recognition failed (Android's error code). */
export function assistSpeechNote(fields: Record<string, unknown>): void {
  try {
    post(JSON.stringify(fields), "assist");
  } catch { /* never breaks the sheet */ }
}

/** Diagnostics timers must never keep a non-browser runtime (tests) alive. */
function unref<T>(timer: T): T {
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

const round = (v: number | undefined, digits = 4) =>
  typeof v === "number" && Number.isFinite(v) ? Number(v.toFixed(digits)) : null;

const NOOP: CallAudioDiagnostics = { frameDecoded() {}, workletStatus() {}, note() {}, stop() {} };

/** Never throws: a diagnostics failure must not break the call. */
export function startCallAudioDiagnostics(graph: Graph): CallAudioDiagnostics {
  try {
    return start(graph);
  } catch {
    return NOOP;
  }
}

function start(graph: Graph): CallAudioDiagnostics {
  const { audioContext, outputGain, outputAnalyser } = graph;
  const id = Math.random().toString(36).slice(2, 8);
  const started = performance.now();
  let framesDecoded = 0;
  let framesToAvatar = 0;
  let framesToWorklet = 0;
  let decodedPeak = 0;
  let workletMessages = 0;
  let worklet: Record<string, unknown> = {};
  let outputPeakRms = 0;
  let stopped = false;
  let inputPeakRms = 0;
  let playedAtLastCheck = 0;
  // TASK-4083: breaks in the voice, and the longest wait for its next audio since the last report.
  let gaps = 0;
  let gapMsTotal = 0;
  let lastFrameAt = 0;
  let longestWaitMs = 0;
  const samples = new Float32Array(outputAnalyser.fftSize);
  let micSamples: Float32Array<ArrayBuffer> | null = null;
  const rms = (analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>) => {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / buf.length);
  };

  // Sample the post-worklet signal level (pre-gain) a few times a second so a
  // silent worklet output is distinguishable from a silent device route; the
  // mic's level the same way, so a silent capture shows in the log.
  const sampleOutput = () => {
    try {
      outputPeakRms = Math.max(outputPeakRms, rms(outputAnalyser, samples));
    } catch { /* closed context */ }
    try {
      const mic = graph.micAnalyser?.();
      if (!mic) return;
      if (micSamples?.length !== mic.fftSize) micSamples = new Float32Array(mic.fftSize);
      inputPeakRms = Math.max(inputPeakRms, rms(mic, micSamples));
    } catch { /* closed context */ }
  };
  const sampler = unref(setInterval(sampleOutput, 250));

  const snapshot = (reason: string, extra: Record<string, unknown> = {}) => {
    const ctx = audioContext as AudioContext & { sinkId?: unknown };
    const sinkId = typeof ctx.sinkId === "string" ? ctx.sinkId || "default" : ctx.sinkId ? "object" : undefined;
    const data = {
      id,
      reason,
      t: Math.round((performance.now() - started) / 1000),
      state: audioContext.state,
      sampleRate: audioContext.sampleRate,
      baseLatency: round(audioContext.baseLatency),
      outputLatency: round(audioContext.outputLatency),
      currentTime: round(audioContext.currentTime, 2),
      gain: round(outputGain.gain.value, 3),
      sinkId,
      speaker: speakerName(ctx.sinkId),
      visibility: document.visibilityState,
      mobileOptimized: graph.mobileOptimized,
      framesDecoded,
      framesToAvatar,
      framesToWorklet,
      decodedPeak: round(decodedPeak),
      outputPeakRms: round(outputPeakRms),
      inputPeakRms: round(inputPeakRms),
      workletMessages,
      worklet,
      gaps,
      gapMsTotal,
      longestWaitMs,
      ...extra,
      mic: (() => { try { return graph.mic?.() ?? null; } catch { return null; } })(),
    };
    decodedPeak = 0;
    outputPeakRms = 0;
    inputPeakRms = 0;
    longestWaitMs = 0;
    post(JSON.stringify(data));
  };

  const onState = () => snapshot("statechange");
  audioContext.addEventListener?.("statechange", onState);
  /** A stalled context, a reply that decodes but never sounds, or a dead mic. */
  const looksSilent = () => {
    const played = framesToWorklet - playedAtLastCheck;
    playedAtLastCheck = framesToWorklet;
    return audioContext.state !== "running"
      || (played > 0 && decodedPeak > 0 && outputPeakRms === 0)
      || (!!graph.micAnalyser?.() && inputPeakRms === 0);
  };
  const timer = unref(setInterval(() => {
    if (looksSilent()) snapshot("silent");
    else decodedPeak = outputPeakRms = inputPeakRms = 0;
  }, CHECK_EVERY_MS));
  snapshot("setup");

  return {
    frameDecoded(frame, toAvatar) {
      framesDecoded++;
      const now = performance.now();
      if (lastFrameAt) longestWaitMs = Math.max(longestWaitMs, Math.round(now - lastFrameAt));
      lastFrameAt = now;
      if (toAvatar) framesToAvatar++;
      else framesToWorklet++;
      for (let i = 0; i < frame.length; i += 8) {
        const v = Math.abs(frame[i]);
        if (v > decodedPeak) decodedPeak = v;
      }
    },
    workletStatus(data) {
      workletMessages++;
      if (!data || typeof data !== "object") return;
      const d = data as Record<string, unknown>;
      if (typeof d.gapMs === "number") {
        gaps++;
        gapMsTotal += d.gapMs;
        snapshot("gap", { gapMs: d.gapMs });
        return;
      }
      if (typeof d.totalAudioPlayed !== "number") return;
      worklet = {
        totalAudioPlayed: round(d.totalAudioPlayed as number, 2),
        actualAudioPlayed: round(d.actualAudioPlayed as number, 2),
        bufferedSamples: d.bufferedSamples ?? null,
        underruns: d.underruns ?? null,
      };
    },
    note(fields) {
      try { post(JSON.stringify({ id, reason: "note", ...fields })); } catch { /* never breaks the call */ }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      clearInterval(sampler);
      audioContext.removeEventListener?.("statechange", onState);
      snapshot("stop");
    },
  };
}
