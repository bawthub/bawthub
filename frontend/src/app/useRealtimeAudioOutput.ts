"use client";

import { speakAudioNote } from "./callAudioDiagnostics";
import { useCallback, useRef } from "react";
import { pushAvatarSpeech } from "./avatar/live/liveAvatarSink";

// Chat TTS buffers a whole reply ahead of realtime (synthesis runs ~3.7x
// faster than playback), so the output worklet needs a max buffer large enough
// that a long reply never trips its live-call drop/catch-up logic and
// fast-forwards. 10 minutes is far beyond any single reply while still bounding
// runaway growth. Live voice calls (useAudioProcessor) don't pass this and keep
// the worklet's 30s default. (TASK-447 follow-up)
const CHAT_OUTPUT_MAX_BUFFER_MS = 600_000;
// Spoken replies start after 600 ms of audio, not the call path's 240 ms, so a
// short first chunk doesn't play, starve mid-word and click (TASK-2949).
const CHAT_OUTPUT_START_BUFFER_MS = 600;

const getAudioWorkletNode = async (
  audioContext: AudioContext,
  name: string,
  options?: AudioWorkletNodeOptions,
) => {
  try {
    return new AudioWorkletNode(audioContext, name, options);
  } catch {
    await audioContext.audioWorklet.addModule(`/${name}.js`);
    return new AudioWorkletNode(audioContext, name, options ?? {});
  }
};

export interface RealtimeAudioOutput {
  audioContext: AudioContext;
  decoder: Worker;
  outputWorklet: AudioWorkletNode;
  outputAnalyser: AnalyserNode;
  outputGain: GainNode;
  /** iOS Silent-switch bypass: <audio> element the output plays through. */
  sinkEl: HTMLAudioElement | null;
  streamDest: MediaStreamAudioDestinationNode | null;
}

/** Sees each decoded output frame; false keeps it off the live output. */
export type FrameTap = (frame: Float32Array, sampleRate: number) => boolean;

type SuspendableOutput = Pick<RealtimeAudioOutput, "audioContext" | "sinkEl">;

/** Pause the sink and suspend the context. Suspends in every state but
 * "closed": right after resume() Chromium still reports "suspended", and a
 * suspend queued after that pending resume must still win (TASK-1115). */
export function suspendOutputNodes(output: SuspendableOutput): void {
  output.sinkEl?.pause();
  if (output.audioContext.state !== "closed") {
    void output.audioContext.suspend().catch(() => {});
  }
}

/* ── Autoplay block (TASK-3020) ──────────────────────────────────────
 * A page nobody has clicked or typed in since it loaded (a reload, a tab left
 * open) may not start audio: the browser refuses the sink's play() and leaves
 * the AudioContext suspended. The reply then arrived and played nothing, with
 * no sign why. Record the block so the chat can offer a one-tap "play", and
 * keep the context suspended meanwhile so the worklet holds the reply instead
 * of draining it into a paused sink. */
let soundBlocked = false;
const soundBlockedListeners = new Set<(blocked: boolean) => void>();

function setSoundBlocked(next: boolean): void {
  if (soundBlocked === next) return;
  soundBlocked = next;
  for (const listener of soundBlockedListeners) listener(next);
}

export function isSoundBlocked(): boolean {
  return soundBlocked;
}

export function onSoundBlockedChange(listener: (blocked: boolean) => void): () => void {
  soundBlockedListeners.add(listener);
  return () => soundBlockedListeners.delete(listener);
}

/** Only an untouched page can be autoplay-blocked; browsers without the
 * userActivation API report undefined and rely on the sink's refusal. */
const pageNeverActivated = () =>
  (globalThis.navigator as Navigator & { userActivation?: { hasBeenActive: boolean } } | undefined)
    ?.userActivation?.hasBeenActive === false;

const RESUME_BLOCK_CHECK_MS = 500;

/** Wait for `promise`, but no longer than `ms`: a blocked resume() may never settle. */
export function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    void promise.then(
      () => { clearTimeout(timer); resolve(); },
      () => { clearTimeout(timer); resolve(); },
    );
  });
}

/** The sink's play() failed. An autoplay refusal marks sound blocked and
 * holds the reply in the worklet until the user lets it play. */
function noteSinkRefused(event: string, error: unknown, audioContext: AudioContext): void {
  speakAudioNote({ event, error: errorName(error), state: audioContext.state });
  if (errorName(error) !== "NotAllowedError") return;
  setSoundBlocked(true);
  if (audioContext.state !== "closed") void audioContext.suspend().catch(() => {});
}

export function resumeOutputNodes(output: SuspendableOutput): void {
  const before = output.audioContext.state;
  if (output.sinkEl?.paused) {
    void output.sinkEl.play()
      .then(() => setSoundBlocked(false))
      .catch((error: unknown) => noteSinkRefused("sink-play-refused", error, output.audioContext));
  }
  if (before === "suspended") {
    void output.audioContext.resume()
      .then(() => {
        if (output.audioContext.state !== "running") speakAudioNote({ event: "resume-not-running", state: output.audioContext.state });
        else if (!output.sinkEl || !output.sinkEl.paused) setSoundBlocked(false);
      })
      .catch((error: unknown) => speakAudioNote({ event: "resume-refused", error: errorName(error) }));
    // Chromium leaves a blocked resume() pending rather than rejecting it.
    setTimeout(() => {
      if (output.audioContext.state === "suspended" && pageNeverActivated()) setSoundBlocked(true);
    }, RESUME_BLOCK_CHECK_MS);
  }
}

/** Seconds of reply audio still queued: the backlog last reported, counted down
 * only while the context plays (a suspended context drains nothing). */
export function remainingBufferedSeconds(buffered: number, updatedAt: number, now: number, draining: boolean): number {
  if (buffered <= 0) return 0;
  if (!draining || updatedAt <= 0) return buffered;
  return Math.max(0, buffered - (now - updatedAt) / 1000);
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : String(error));

export const useRealtimeAudioOutput = () => {
  const outputRef = useRef<RealtimeAudioOutput | null>(null);
  // setupOutput is shared by every voice consumer through VoiceCallContext.
  // Keep the in-flight guard here (at the shared boundary), not in individual
  // hooks, or two consumers can build competing AudioContexts and whichever
  // finishes last silently strands the other's decoder/worklet.
  const setupPromiseRef = useRef<Promise<RealtimeAudioOutput> | null>(null);
  const bufferedSecondsRef = useRef(0);
  const bufferedSecondsUpdatedAtRef = useRef(0);
  // Optional observer of decoded output frames (TASK-2452 live seek capture).
  // Returning false keeps the frame off the live output.
  const frameTapRef = useRef<FrameTap | null>(null);

  const setupOutput = useCallback(async () => {
    if (outputRef.current) return outputRef.current;

    if (setupPromiseRef.current) return setupPromiseRef.current;

    const setupPromise = (async () => {
      const audioContext = new AudioContext();
      // iOS Safari: start the resume synchronously, BEFORE any await. Resuming
    // after an await (e.g. the worklet module load below) falls outside the
    // triggering user-gesture window, so the context stays suspended and no
    // audio is ever heard. Also push one silent buffer through to unlock
    // WebAudio on iOS. Both are best-effort and harmless on other platforms.
    const resumePromise = audioContext.resume().catch(() => {});
    try {
      const silent = audioContext.createBuffer(1, 1, audioContext.sampleRate);
      const unlockSrc = audioContext.createBufferSource();
      unlockSrc.buffer = silent;
      unlockSrc.connect(audioContext.destination);
      unlockSrc.start(0);
    } catch {
      // unlock is best-effort
    }

    // iOS Silent-switch bypass. Pure WebAudio routed to audioContext
    // .destination is silenced by the hardware Silent/mute switch; audio that
    // plays through an HTMLMediaElement is NOT (only the Web Audio path is
    // gated). So route the whole output through a MediaStream into a
    // playsinline <audio> element instead of straight to destination. Created
    // and play()'d HERE — before the worklet await — so play() stays inside
    // the user-gesture window (same reason resume() above is started early).
    // Approach per swevans/unmute. A muted/volume-0 side clip does NOT work;
    // the actual output must flow through the element.
    // TASK-2958: Android has no silent switch to bypass, and there the
    // MediaStream <audio> path took audio focus (music ducked) yet stayed
    // silent while another app played; calls, which use destination, were
    // audible. So Android plays straight to destination.
    const useMediaElementSink = !/Android/i.test(globalThis.navigator?.userAgent ?? "");
    const sink = (() => {
      if (!useMediaElementSink) return { sinkEl: null, streamDest: null };
      try {
        const streamDest = audioContext.createMediaStreamDestination();
        const sinkEl = new Audio();
        sinkEl.srcObject = streamDest.stream;
        sinkEl.setAttribute("playsinline", "");
        // TASK-3020: a page set up without a gesture (the first reply after
        // a reload) is refused here, before any resumeOutput can notice.
        void sinkEl.play()
          .then(() => setSoundBlocked(false))
          .catch((error: unknown) => noteSinkRefused("setup-sink-play-refused", error, audioContext));
        return { sinkEl, streamDest };
      } catch {
        // MediaStream sink unsupported → fall back to direct output below.
        return { sinkEl: null, streamDest: null };
      }
    })();
    const { sinkEl, streamDest } = sink;

    const outputWorklet = await getAudioWorkletNode(
      audioContext,
      "audio-output-processor",
      {
        processorOptions: {
          maxBufferMs: CHAT_OUTPUT_MAX_BUFFER_MS,
          initialBufferMs: CHAT_OUTPUT_START_BUFFER_MS,
        },
      },
    );
    // Makeup-gain stage: worklet → gain → (media-stream sink | destination).
    // Boosts the low-level moshi TTS PCM so it isn't much quieter than other
    // media. Driven by the TTS `chat_output_gain` setting via setOutputGain().
    const outputGain = audioContext.createGain();
    outputGain.gain.value = 1;
    outputWorklet.connect(outputGain);
    if (streamDest) {
      outputGain.connect(streamDest);
    } else {
      outputGain.connect(audioContext.destination);
    }

    const outputAnalyser = audioContext.createAnalyser();
    outputAnalyser.fftSize = 1024;
    outputAnalyser.smoothingTimeConstant = 0.72;
    outputWorklet.connect(outputAnalyser);
    outputWorklet.port.onmessage = (event: MessageEvent<unknown>) => {
      const data =
        event.data && typeof event.data === "object"
          ? (event.data as { bufferedSamples?: unknown })
          : null;
      const bufferedSamples =
        typeof data?.bufferedSamples === "number" ? data.bufferedSamples : 0;
      bufferedSecondsRef.current = Math.max(0, bufferedSamples / audioContext.sampleRate);
      bufferedSecondsUpdatedAtRef.current = performance.now();
    };

    const decoder = new Worker("/decoderWorker.min.js");
    decoder.onmessage = (event: MessageEvent<unknown>) => {
      const data = Array.isArray(event.data) ? event.data : null;
      const frame = data?.[0];
      if (!frame) return;
      const tap = frameTapRef.current;
      if (tap && frame instanceof Float32Array && !tap(frame, audioContext.sampleRate)) return;
      // Live avatar (TASK-2825): it plays this speech in sync with the face.
      if (frame instanceof Float32Array && pushAvatarSpeech(frame, audioContext.sampleRate)) return;
      outputWorklet.port.postMessage({
        frame,
        type: "audio",
        micDuration: 0,
      });
    };

    decoder.postMessage({
      command: "init",
      bufferLength: (960 * audioContext.sampleRate) / 24000,
      decoderSampleRate: 24000,
      outputBufferSampleRate: audioContext.sampleRate,
      resampleQuality: 0,
    });

    // TASK-3217: never wait on the resume itself. On a page nobody has clicked
    // since it loaded, Chromium leaves resume() pending until a gesture, so
    // awaiting it hung setup: outputRef stayed empty, every reply was queued
    // and dropped, and neither the Play prompt nor a later tap could start
    // sound until the page was reloaded. A blocked context is still usable:
    // it holds the reply until resumeOutputNodes() wakes it inside a gesture.
    await settleWithin(resumePromise, RESUME_BLOCK_CHECK_MS);
    speakAudioNote({ event: "setup", state: audioContext.state, sampleRate: audioContext.sampleRate, sink: sinkEl ? "media-element" : "destination" });
    audioContext.addEventListener("statechange", () => speakAudioNote({ event: "statechange", state: audioContext.state }));

      outputRef.current = {
        audioContext,
        decoder,
        outputWorklet,
        outputAnalyser,
        outputGain,
        sinkEl,
        streamDest,
      };

      return outputRef.current;
    })();

    setupPromiseRef.current = setupPromise;
    try {
      return await setupPromise;
    } finally {
      if (setupPromiseRef.current === setupPromise) {
        setupPromiseRef.current = null;
      }
    }
  }, []);

  const playOpusChunk = useCallback((opus: Uint8Array) => {
    const output = outputRef.current;
    if (!output) {
      console.warn("[audio-output] playOpusChunk dropped: output not initialized");
      return;
    }
    output.decoder.postMessage(
      { command: "decode", pages: opus },
      [opus.buffer],
    );
  }, []);

  const getBufferedSeconds = useCallback(() => {
    const output = outputRef.current;
    return remainingBufferedSeconds(
      bufferedSecondsRef.current,
      bufferedSecondsUpdatedAtRef.current,
      performance.now(),
      output?.audioContext.state === "running",
    );
  }, []);

  // TASK-3003: the worklet reports its backlog only when a chunk arrives, and
  // getBufferedSeconds counts it down while the context runs. A suspended
  // context stops that count, so store what is left at suspend (not the stale
  // backlog from the last chunk) and restart the count on resume. Otherwise
  // the idle suspend after a reply brought back seconds of "buffered" audio,
  // the reply looked like it was playing again, and the phone re-paused the
  // user's music a moment after releasing it.
  const freezeBufferedSeconds = useCallback(() => {
    bufferedSecondsRef.current = getBufferedSeconds();
    bufferedSecondsUpdatedAtRef.current = performance.now();
  }, [getBufferedSeconds]);

  // Release the iOS audio session while TTS is idle WITHOUT tearing the
  // pipeline down. On iOS the playing MediaStream <audio> sink and a "running"
  // AudioContext each hold the audio session (ducking the user's music, showing
  // the audio-in-use indicator) even when no sound is flowing. Pausing the sink
  // + suspending the context releases it; resumeOutput restores both before the
  // next utterance. Both resume without a fresh user gesture once the pipeline
  // was initially unlocked inside one. (TASK-447)
  const suspendOutput = useCallback(() => {
    const output = outputRef.current;
    if (!output) return;
    freezeBufferedSeconds();
    suspendOutputNodes(output);
  }, [freezeBufferedSeconds]);

  const resumeOutput = useCallback(() => {
    const output = outputRef.current;
    if (!output) return;
    freezeBufferedSeconds();
    resumeOutputNodes(output);
  }, [freezeBufferedSeconds]);

  const shutdownOutput = useCallback(() => {
    const output = outputRef.current;
    if (!output) return;

    output.outputWorklet.disconnect();
    output.outputWorklet.port.onmessage = null;
    if (output.sinkEl) {
      output.sinkEl.pause();
      output.sinkEl.srcObject = null;
    }
    output.decoder.terminate();
    void output.audioContext.close();
    bufferedSecondsRef.current = 0;
    bufferedSecondsUpdatedAtRef.current = 0;
    outputRef.current = null;
    setupPromiseRef.current = null;
  }, []);

  const setOutputGain = useCallback((value: number) => {
    const gain = outputRef.current?.outputGain;
    if (!gain) return;
    // Clamp to the same bounds as the backend chat_output_gain setting.
    gain.gain.setValueAtTime(Math.max(0.5, Math.min(4, value)), gain.context.currentTime);
  }, []);

  const setFrameTap = useCallback((tap: FrameTap | null) => {
    frameTapRef.current = tap;
  }, []);

  return {
    setFrameTap,
    bufferedSecondsRef,
    getBufferedSeconds,
    outputRef,
    setupOutput,
    playOpusChunk,
    setOutputGain,
    suspendOutput,
    resumeOutput,
    shutdownOutput,
  };
};
