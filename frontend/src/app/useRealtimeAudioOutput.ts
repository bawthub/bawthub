"use client";

import { speakAudioNote } from "./callAudioDiagnostics";
import { useCallback, useRef } from "react";
import { followSpeaker } from "./audioDevices";
import { inNativeShell, shellInfo } from "@/lib/nativeShell";
import { connectNativeSpeech, contextStopped, nativeSpeechAvailable, newSpeechContext, NATIVE_LEAD_SECONDS, type NativeSpeech } from "./nativeShell/nativeSpeech";

/**
 * Speex resampler quality for decoding 24 kHz TTS opus up to the device rate.
 * Quality 0 leaves mirror images of the 9-12 kHz speech band at -52 dB above
 * 12 kHz, heard as hiss on phone speakers; 5 puts them below -110 dB at a
 * negligible CPU cost. (TASK-3520)
 */
export const DECODER_RESAMPLE_QUALITY = 5;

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
// The iPhone app gathers NATIVE_LEAD_SECONDS more before it plays; together
// they would be a long wait, so the page waits only as long as a call does.
const NATIVE_START_BUFFER_MS = 400;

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

// Tap, then the worklet: where every decoded frame goes.
// Returns true when the frame was posted to the worklet (which answers every
// posted frame with one buffer report, in order).
function writeFrame(tap: FrameTap | null, worklet: AudioWorkletNode, sampleRate: number, frame: Float32Array): boolean {
  if (tap && !tap(frame, sampleRate)) return false;
  worklet.port.postMessage({ frame, type: "audio", micDuration: 0 });
  return true;
}

export interface RealtimeAudioOutput {
  audioContext: AudioContext;
  decoder: Worker;
  outputWorklet: AudioWorkletNode;
  outputAnalyser: AnalyserNode;
  outputGain: GainNode;
  /** iOS Silent-switch bypass: <audio> element the output plays through. */
  sinkEl: HTMLAudioElement | null;
  streamDest: MediaStreamAudioDestinationNode | null;
  /** TASK-4248: the iPhone app plays the sound instead of the page. */
  native: NativeSpeech | null;
  /** TASK-3798: stops following the picked speaker. */
  stopSpeaker: () => void;
}

/** Sees each decoded output frame; false keeps it off the live output. */
export type FrameTap = (frame: Float32Array, sampleRate: number) => boolean;

type SuspendableOutput = Pick<RealtimeAudioOutput, "audioContext" | "sinkEl"> & Partial<Pick<RealtimeAudioOutput, "native">>;

/* TASK-3468: counts our own suspends per context. The autoplay check after a
 * resume must not read a suspend WE made (the idle suspend between turns) as
 * the browser refusing to play. */
const suspendGeneration = new WeakMap<BaseAudioContext, number>();

/** Pause the sink and suspend the context. Suspends in every state but
 * "closed": right after resume() Chromium still reports "suspended", and a
 * suspend queued after that pending resume must still win (TASK-1115). */
export function suspendOutputNodes(output: SuspendableOutput): void {
  suspendGeneration.set(output.audioContext, (suspendGeneration.get(output.audioContext) ?? 0) + 1);
  output.sinkEl?.pause();
  output.native?.hold(true);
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
  const stopped = contextStopped(output.audioContext);
  output.native?.hold(false);
  if (output.sinkEl?.paused) {
    void output.sinkEl.play()
      .then(() => setSoundBlocked(false))
      .catch((error: unknown) => noteSinkRefused("sink-play-refused", error, output.audioContext));
  }
  if (stopped) {
    void output.audioContext.resume()
      .then(() => {
        if (output.audioContext.state !== "running") speakAudioNote({ event: "resume-not-running", state: output.audioContext.state });
        else if (!output.sinkEl || !output.sinkEl.paused) setSoundBlocked(false);
      })
      .catch((error: unknown) => speakAudioNote({ event: "resume-refused", error: errorName(error) }));
    // Chromium leaves a blocked resume() pending rather than rejecting it.
    const generation = suspendGeneration.get(output.audioContext) ?? 0;
    setTimeout(() => {
      if ((suspendGeneration.get(output.audioContext) ?? 0) !== generation) return;
      if (contextStopped(output.audioContext) && pageNeverActivated()) setSoundBlocked(true);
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

/** Close an output, or what a failed setup had built of one. */
export function disposeOutput(output: Partial<RealtimeAudioOutput>): void {
  output.stopSpeaker?.();
  output.native?.close();
  if (output.outputWorklet) {
    output.outputWorklet.disconnect();
    output.outputWorklet.port.onmessage = null;
  }
  if (output.sinkEl) {
    output.sinkEl.pause();
    output.sinkEl.srcObject = null;
  }
  output.decoder?.terminate();
  if (output.audioContext && output.audioContext.state !== "closed") void output.audioContext.close().catch(() => {});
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
  // TASK-3492: frames written to the worklet that it has not yet played out.
  // Set on every write; cleared only by the worklet's own "drained" message
  // once it has also reported on every write (posts and reports are ordered),
  // or by a reset, which empties it.
  const sinkPostedRef = useRef(0);
  const sinkReportedRef = useRef(0);
  const sinkPendingRef = useRef(false);
  // Optional observer of decoded output frames (TASK-2452 live seek capture).
  // Returning false keeps the frame off the live output.
  const frameTapRef = useRef<FrameTap | null>(null);

  const setupOutput = useCallback(async () => {
    if (outputRef.current) return outputRef.current;

    if (setupPromiseRef.current) return setupPromiseRef.current;

    const built: Partial<RealtimeAudioOutput> = {};
    const setupPromise = (async () => {
      // The app says how it plays sound; inside it, sound needs no gesture.
      if (inNativeShell()) await shellInfo();
      const useNative = nativeSpeechAvailable();
      const audioContext = built.audioContext = useNative ? newSpeechContext() : new AudioContext();
      // iOS Safari: start the resume synchronously, BEFORE any await. Resuming
    // after an await (e.g. the worklet module load below) falls outside the
    // triggering user-gesture window, so the context stays suspended and no
    // audio is ever heard. Also push one silent buffer through to unlock
    // WebAudio on iOS. Both are best-effort and harmless on other platforms.
    const resumePromise = audioContext.resume().catch(() => {});
    if (!useNative) try {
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
    const useMediaElementSink = !useNative && !/Android/i.test(globalThis.navigator?.userAgent ?? "");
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
    built.sinkEl = sinkEl;

    const outputWorklet = built.outputWorklet = await getAudioWorkletNode(
      audioContext,
      "audio-output-processor",
      {
        processorOptions: {
          maxBufferMs: CHAT_OUTPUT_MAX_BUFFER_MS,
          initialBufferMs: useNative ? NATIVE_START_BUFFER_MS : CHAT_OUTPUT_START_BUFFER_MS,
        },
      },
    );
    // Makeup-gain stage: worklet → gain → (media-stream sink | destination).
    // Boosts the low-level moshi TTS PCM so it isn't much quieter than other
    // media. Driven by the TTS `chat_output_gain` setting via setOutputGain().
    const outputGain = audioContext.createGain();
    outputGain.gain.value = 1;
    outputWorklet.connect(outputGain);
    const native = built.native = useNative ? await connectNativeSpeech(audioContext, "live", () => !sinkPendingRef.current) : null;
    if (native) {
      outputGain.connect(native.input);
    } else if (streamDest) {
      outputGain.connect(streamDest);
    } else {
      outputGain.connect(audioContext.destination);
    }

    const outputAnalyser = audioContext.createAnalyser();
    outputAnalyser.fftSize = 1024;
    outputAnalyser.smoothingTimeConstant = 0.72;
    if (native) {
      // The mouth moves with what is heard, which is this much later.
      const delay = audioContext.createDelay(1);
      delay.delayTime.value = NATIVE_LEAD_SECONDS;
      outputWorklet.connect(delay).connect(outputAnalyser);
    } else {
      outputWorklet.connect(outputAnalyser);
    }
    outputWorklet.port.onmessage = (event: MessageEvent<unknown>) => {
      const data =
        event.data && typeof event.data === "object"
          ? (event.data as { bufferedSamples?: unknown })
          : null;
      const bufferedSamples =
        typeof data?.bufferedSamples === "number" ? data.bufferedSamples : 0;
      bufferedSecondsRef.current = Math.max(0, bufferedSamples / audioContext.sampleRate);
      bufferedSecondsUpdatedAtRef.current = performance.now();
      if ((event.data as { drained?: unknown } | null)?.drained === true) {
        if (sinkReportedRef.current >= sinkPostedRef.current) sinkPendingRef.current = false;
        return;
      }
      if (typeof data?.bufferedSamples === "number") sinkReportedRef.current++;
    };

    const decoder = built.decoder = new Worker("/decoderWorker.min.js");
    decoder.onmessage = (event: MessageEvent<unknown>) => {
      const data = Array.isArray(event.data) ? event.data : null;
      const frame = data?.[0];
      if (frame instanceof Float32Array && writeFrame(frameTapRef.current, outputWorklet, audioContext.sampleRate, frame)) { sinkPostedRef.current++; sinkPendingRef.current = true; }
    };

    decoder.postMessage({
      command: "init",
      bufferLength: (960 * audioContext.sampleRate) / 24000,
      decoderSampleRate: 24000,
      outputBufferSampleRate: audioContext.sampleRate,
      resampleQuality: DECODER_RESAMPLE_QUALITY,
    });

    // TASK-3217: never wait on the resume itself. On a page nobody has clicked
    // since it loaded, Chromium leaves resume() pending until a gesture, so
    // awaiting it hung setup: outputRef stayed empty, every reply was queued
    // and dropped, and neither the Play prompt nor a later tap could start
    // sound until the page was reloaded. A blocked context is still usable:
    // it holds the reply until resumeOutputNodes() wakes it inside a gesture.
    await settleWithin(resumePromise, RESUME_BLOCK_CHECK_MS);
    speakAudioNote({ event: "setup", state: audioContext.state, sampleRate: audioContext.sampleRate, sink: native ? "app" : sinkEl ? "media-element" : "destination" });
    audioContext.addEventListener("statechange", () => {
      speakAudioNote({ event: "statechange", state: audioContext.state });
      // TASK-3468: a context that is actually running is not blocked; clear a
      // stale block so a later reply isn't held behind the Play prompt.
      if (audioContext.state === "running" && (!sinkEl || !sinkEl.paused)) setSoundBlocked(false);
    });

      outputRef.current = {
        audioContext,
        decoder,
        outputWorklet,
        outputAnalyser,
        outputGain,
        sinkEl,
        streamDest,
        native,
        // The app plays where the phone does.
        stopSpeaker: native ? () => {} : followSpeaker(sinkEl ?? audioContext),
      };

      return outputRef.current;
    })();

    setupPromiseRef.current = setupPromise;
    try {
      return await setupPromise;
    } catch (error) {
      // Every retry builds a new AudioContext, and browsers allow only a few.
      disposeOutput(built);
      throw error;
    } finally {
      if (setupPromiseRef.current === setupPromise) {
        setupPromiseRef.current = null;
      }
    }
  }, []);

  /** TASK-3492: write one already-decoded frame to the output. */
  const playFrame = useCallback((frame: Float32Array) => {
    const output = outputRef.current;
    if (output && writeFrame(frameTapRef.current, output.outputWorklet, output.audioContext.sampleRate, frame)) { sinkPostedRef.current++; sinkPendingRef.current = true; }
  }, []);

  /** TASK-3492: everything written has played out. */
  const sinkIdle = useCallback(() => !sinkPendingRef.current && !outputRef.current?.native?.tail(), []);

  /** TASK-3547: frames written to the speaker output so far (for the playback report). */
  const framesWritten = useCallback(() => sinkPostedRef.current, []);

  /** TASK-3492: drop queued output; the worklet is empty once it takes the reset. */
  const resetOutput = useCallback(() => {
    outputRef.current?.outputWorklet.port.postMessage({ type: "reset" });
    // After the reset, so nothing queued before it follows.
    outputRef.current?.native?.clear();
    bufferedSecondsRef.current = 0;
    sinkPendingRef.current = false;
  }, []);

  /**
   * TASK-3492: a decoder of its own for one voice socket. Pages go in with a
   * tag and each decoded frame comes back with the tag of the call that
   * produced it. Null until the output is built.
   */
  const createTaggedDecoder = useCallback((onFrame: (tag: string, frame: Float32Array) => void, onAck?: (tag: string) => void) => {
    const output = outputRef.current;
    if (!output) return null;
    const worker = new Worker("/taggedDecoderWorker.js");
    worker.onmessage = (event: MessageEvent<{ tag?: string; frame?: unknown; ack?: boolean }>) => {
      const { tag, frame, ack } = event.data ?? {};
      if (typeof tag !== "string") return;
      if (ack) onAck?.(tag);
      else if (frame instanceof Float32Array) onFrame(tag, frame);
    };
    const sampleRate = output.audioContext.sampleRate;
    worker.postMessage({ command: "init", bufferLength: (960 * sampleRate) / 24000, decoderSampleRate: 24000, outputBufferSampleRate: sampleRate, resampleQuality: DECODER_RESAMPLE_QUALITY });
    return {
      context: output.audioContext,
      decode: (tag: string, page: Uint8Array) => worker.postMessage({ command: "decode", tag, pages: page }, [page.buffer]),
      close: () => worker.terminate(),
    };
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

  const pageBufferedSeconds = useCallback(() => {
    const output = outputRef.current;
    return remainingBufferedSeconds(
      bufferedSecondsRef.current,
      bufferedSecondsUpdatedAtRef.current,
      performance.now(),
      output?.audioContext.state === "running",
    );
  }, []);

  /** Seconds of reply audio not heard yet, including what the iPhone app still has. */
  const getBufferedSeconds = useCallback(
    () => pageBufferedSeconds() + (outputRef.current?.native?.tail() ?? 0),
    [pageBufferedSeconds],
  );

  // TASK-3003: the worklet reports its backlog only when a chunk arrives, and
  // getBufferedSeconds counts it down while the context runs. A suspended
  // context stops that count, so store what is left at suspend (not the stale
  // backlog from the last chunk) and restart the count on resume. Otherwise
  // the idle suspend after a reply brought back seconds of "buffered" audio,
  // the reply looked like it was playing again, and the phone re-paused the
  // user's music a moment after releasing it.
  const freezeBufferedSeconds = useCallback(() => {
    bufferedSecondsRef.current = pageBufferedSeconds();
    bufferedSecondsUpdatedAtRef.current = performance.now();
  }, [pageBufferedSeconds]);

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

    disposeOutput(output);
    bufferedSecondsRef.current = 0;
    bufferedSecondsUpdatedAtRef.current = 0;
    sinkPostedRef.current = 0;
    sinkReportedRef.current = 0;
    sinkPendingRef.current = false;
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
    playFrame,
    sinkIdle,
    framesWritten,
    resetOutput,
    createTaggedDecoder,
    setOutputGain,
    suspendOutput,
    resumeOutput,
    shutdownOutput,
  };
};
