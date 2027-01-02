import { useRef, useCallback } from "react";
import type OpusRecorder from "opus-recorder";
import { createMicOpusRecorder, releaseMicOpusRecorder } from "./micOpusRecorder";
import { keepCallAudioRunning, micSnapshot, restartStuckAudio, silentLoop } from "./callAudioKeepAlive";
import { createOpusStartupBuffer } from "./opusStartupBuffer";
import { DECODER_RESAMPLE_QUALITY } from "./useRealtimeAudioOutput";
import { useVoiceCallControls, type HeardLine } from "./voiceCallControls";
import { startCallAudioDiagnostics, type CallAudioDiagnostics } from "./callAudioDiagnostics";
import { openCallMic, type CallMic } from "./callMic";
import { getAudioWorkletNode, type ProcessorNode } from "./audioWorklet";
import { followSpeaker } from "./audioDevices";
import { CallWordClock } from "./chat/voice/callWordClock";
import { PageAudioStopped, startNativeMicSource, type NativeMicSource } from "./nativeShell/handsFree";
import type { PlacedCall } from "./nativeShell/phoneCall";
import { connectNativeSpeech, nativeSpeechAvailable, newSpeechContext, NATIVE_LEAD_SECONDS, type NativeSpeech } from "./nativeShell/nativeSpeech";

export interface AudioProcessor {
  audioContext: AudioContext;
  opusRecorder: OpusRecorder;
  decoder: DecoderWorker;
  outputWorklet: ProcessorNode;
  inputAnalyser: AnalyserNode;
  outputAnalyser: AnalyserNode;
  /** TASK-4808: what the avatar's mouth follows; its own only when the iPhone app plays the voice. */
  mouthAnalyser: AnalyserNode;
  /** TASK-2785: taps the caller's mic for the bar's level meter; null if unavailable. */
  micAnalyser: AnalyserNode | null;
  inputBuffer: ReturnType<typeof createOpusStartupBuffer>;
  /** TASK-2863: call volume stage between the output worklet and the speakers. */
  outputGain?: GainNode;
  stopVolume?: () => void;
  /** TASK-2884: call-audio diagnostics reported to /api/clog. */
  diagnostics?: CallAudioDiagnostics;
  /** TASK-2884: resumes the call's audio after a headset route change. */
  stopKeepAlive?: () => void;
  /** TASK-3383: the hands-free call's native phone mic, instead of getUserMedia. */
  nativeMic?: NativeMicSource;
  /** TASK-4503: the iPhone app plays the bot's voice instead of the page. */
  nativeSpeech?: NativeSpeech;
  /** TASK-3385: the call's mic, owned here and fed to the encoder on audioContext. */
  mic?: CallMic;
  /** TASK-3870: shows the reply's words as their audio is heard. */
  words?: CallWordClock<HeardLine>;
  /** TASK-3915: the server cut the reply. Silences what is queued, and what is
   *  still being decoded, until `replyStarted`. */
  cutReply?: () => void;
  /** TASK-3915: a new reply was announced; its audio plays. */
  replyStarted?: () => void;
  /** TASK-3798: stops following the picked speaker. */
  stopSpeaker?: () => void;
}

/** An encoder that never answers can't keep the rest open. */
const RECORDER_CLOSE_MS = 2000;

/** Closes the mic first. A step that fails or hangs never keeps the later ones from running. */
async function disposeAudio(processor: Partial<AudioProcessor>) {
  const { opusRecorder, audioContext } = processor;
  const steps: (() => unknown)[] = [
    () => processor.nativeMic?.stop(),
    () => processor.mic?.stop(),
    () => processor.stopKeepAlive?.(),
    () => processor.words?.clear(),
    () => processor.diagnostics?.stop(),
    () => processor.inputBuffer?.stop(),
    () => useVoiceCallControls.getState().setHeadsetMic(false),
    () => useVoiceCallControls.setState({ botSpeaking: false }),
    // close() too, for the recorder's OWN AudioContext and encoder: otherwise repeated calls leak them.
    () => opusRecorder && Promise.race([
      releaseMicOpusRecorder(opusRecorder).then(() => opusRecorder.close()),
      new Promise((resolve) => setTimeout(resolve, RECORDER_CLOSE_MS)),
    ]),
    () => processor.stopSpeaker?.(),
    () => processor.stopVolume?.(),
    () => processor.nativeSpeech?.close(),
    () => processor.outputWorklet?.disconnect(),
    () => processor.outputGain?.disconnect(),
    () => processor.micAnalyser?.disconnect(),
    () => processor.decoder?.terminate(),
    () => (audioContext?.state === "closed" ? undefined : audioContext?.close()),
  ];
  for (const step of steps) {
    try {
      const pending = step();
      if (pending) await pending;
    } catch { /* the rest still closes */ }
  }
}

export const useAudioProcessor = (
  onOpusRecorded: (chunk: Uint8Array) => void,
  options?: { mobileOptimized?: boolean },
) => {
  const audioProcessorRef = useRef<AudioProcessor | null>(null);
  const pendingRef = useRef<{ abort: AbortController; promise: Promise<AudioProcessor> } | null>(null);
  const mobileOptimized = options?.mobileOptimized ?? false;

  /** `place` puts a hands-free call's phone call before its mic. `tappedAt`: when the caller asked for the call, for its log. */
  const setupAudio = useCallback((handsFree = false, place?: () => Promise<PlacedCall>, tappedAt = Date.now()): Promise<AudioProcessor> => {
    if (pendingRef.current) return pendingRef.current.promise;
    const existing = audioProcessorRef.current;
    if (existing && existing.audioContext.state !== "closed") return Promise.resolve(existing);
    audioProcessorRef.current = null;

    const attempt = { abort: new AbortController(), promise: null as unknown as Promise<AudioProcessor> };
    const { signal } = attempt.abort;
    // Defer initialization so pendingRef owns the attempt even if acquisition
    // throws synchronously. Every allocation belongs to this attempt only.
    attempt.promise = Promise.resolve().then(async () => {
      const resources: Partial<AudioProcessor> = {};
      try {
        if (existing) await disposeAudio(existing);
        if (signal.aborted) throw new Error("Voice startup cancelled");
        // TASK-4503: iOS doesn't play the page's own sound during a phone call the app makes.
        const appPlays = handsFree && nativeSpeechAvailable();
        const audioContext = resources.audioContext = appPlays ? newSpeechContext() : new AudioContext();
        if (handsFree) {
          // First: a phone call (TASK-4083) and its mic interrupt this context.
          const stopResuming = keepCallAudioRunning([audioContext]);
          const loop = appPlays ? silentLoop() : null;
          resources.stopKeepAlive = () => { stopResuming(); loop?.stop(); };
          // Not waited for: the phone call interrupts it, and the mic's sound asks again.
          void audioContext.resume().catch(() => undefined);
          // TASK-3383: the phone's own mic, read natively; Android stays out of call mode.
          // It opens while the rest is built (TASK-4537).
          const unstick = restartStuckAudio(audioContext, (stuckMs) => resources.diagnostics?.note({ audioRestarted: stuckMs }));
          resources.nativeMic = startNativeMicSource(audioContext, signal, place, () => { loop?.play(); unstick(); });
        }
        resources.stopSpeaker = followSpeaker(audioContext);
        const outputWorklet = resources.outputWorklet = await getAudioWorkletNode(audioContext, "audio-output-processor", {
          // TASK-2949: 240 ms default still chopped the first word of call replies.
          processorOptions: { initialBufferMs: 400, firstWaitMs: 1200, reportPlayed: true },
        });
        // TASK-2863: the call's volume slider drives this gain (meters stay pre-gain).
        const outputGain = resources.outputGain = audioContext.createGain();
        outputGain.gain.value = useVoiceCallControls.getState().volume;
        outputWorklet.connect(outputGain);
        const nativeSpeech = resources.nativeSpeech = appPlays ? await connectNativeSpeech(audioContext, "live", undefined, (fields) => resources.diagnostics?.note(fields)) : undefined;
        outputGain.connect(nativeSpeech?.input ?? audioContext.destination);
        resources.stopVolume = useVoiceCallControls.subscribe((s) => {
          outputGain.gain.setValueAtTime(s.volume, audioContext.currentTime);
        });
        const outputAnalyser = resources.outputAnalyser = audioContext.createAnalyser();
        // Hands-free compares both levels once per 80 ms mic page, so it needs the whole page.
        outputAnalyser.fftSize = handsFree ? 4096 : mobileOptimized ? 256 : 1024;
        if (nativeSpeech) {
          // The echo gate goes by what is heard, which is about this much later.
          const delay = audioContext.createDelay(1);
          delay.delayTime.value = NATIVE_LEAD_SECONDS;
          outputWorklet.connect(delay).connect(outputAnalyser);
        } else {
          outputWorklet.connect(outputAnalyser);
        }
        const mouthAnalyser = nativeSpeech?.mouth(outputWorklet) ?? outputAnalyser;
        resources.inputAnalyser = outputAnalyser;
        const diagnostics = resources.diagnostics = startCallAudioDiagnostics({
          audioContext, outputGain, outputAnalyser, mobileOptimized,
          mic: () => resources.opusRecorder ? micSnapshot({
            audioContext, stream: resources.mic?.stream, encodedSamplePosition: resources.opusRecorder.encodedSamplePosition,
          }) : null,
          micAnalyser: () => resources.micAnalyser,
        });
        const words = resources.words = new CallWordClock<HeardLine>({
          onWord: (text, line) => useVoiceCallControls.getState().botWordHeard(text, line),
          onHeard: (hearing) => useVoiceCallControls.getState().setBotHeard(hearing),
          onSpeaking: (botSpeaking) => useVoiceCallControls.setState({ botSpeaking }),
          outputLatency: () => (audioContext.baseLatency || 0) + (audioContext.outputLatency || 0) + (nativeSpeech ? NATIVE_LEAD_SECONDS : 0),
        });
        outputWorklet.port.onmessage = (event: MessageEvent<unknown>) => {
          const played = (event.data as { playedSamples?: unknown } | null)?.playedSamples;
          if (typeof played === "number") words.played(played / audioContext.sampleRate);
          else diagnostics.workletStatus(event.data);
        };

        const decoder = resources.decoder = new Worker("/decoderWorker.min.js");
        let micDuration = 0;
        let replyCut = false;
        const cutReply = resources.cutReply = () => {
          replyCut = true;
          outputWorklet.port.postMessage({ type: "reset" });
          // After the reset, so nothing queued before it follows.
          nativeSpeech?.clear();
          words.cut();
        };
        const replyStarted = resources.replyStarted = () => { replyCut = false; words.clear(); };
        decoder.onmessage = (event: MessageEvent<unknown>) => {
          const payload = event.data;
          if (!payload || !Array.isArray(payload)) return;
          if (replyCut && payload[0] instanceof Float32Array) {
            // Never played, but it still counts: the server places later words after it.
            words.frame(payload[0].length / audioContext.sampleRate, true);
            return;
          }
          if (payload[0] instanceof Float32Array) {
            diagnostics.frameDecoded(payload[0]);
            words.frame(payload[0].length / audioContext.sampleRate, false);
          }
          outputWorklet.port.postMessage({ frame: payload[0], type: "audio", micDuration });
        };
        decoder.postMessage({
          command: "init",
          bufferLength: (960 * audioContext.sampleRate) / 24000,
          decoderSampleRate: 24000,
          outputBufferSampleRate: audioContext.sampleRate,
          resampleQuality: DECODER_RESAMPLE_QUALITY,
        });

        const inputBuffer = resources.inputBuffer = createOpusStartupBuffer(onOpusRecorded);
        const { nativeMic } = resources;
        if (nativeMic) {
          const micNode = await nativeMic.connect();
          const { readyMs, at } = await nativeMic.heard;
          if (signal.aborted) throw new Error("Voice startup cancelled");
          const opusRecorder = resources.opusRecorder = createMicOpusRecorder(audioContext.sampleRate, mobileOptimized, micNode);
          opusRecorder.ondataavailable = (data: Uint8Array) => {
            if (signal.aborted) return;
            micDuration = opusRecorder.encodedSamplePosition / 48000;
            inputBuffer.push(data);
          };
          await opusRecorder.start();
          if (signal.aborted) throw new Error("Voice startup cancelled");
          diagnostics.note({ handsFree: true, sink: nativeSpeech ? "app" : "destination", micReadyMs: readyMs, tapToMicMs: at - tappedAt });
          const micAnalyser = resources.micAnalyser = audioContext.createAnalyser();
          micAnalyser.fftSize = 4096;
          micNode.connect(micAnalyser);
          const processor: AudioProcessor = {
            audioContext, opusRecorder, decoder, outputWorklet,
            inputAnalyser: outputAnalyser, outputAnalyser, mouthAnalyser, micAnalyser, inputBuffer,
            outputGain, stopVolume: resources.stopVolume, diagnostics,
            stopKeepAlive: resources.stopKeepAlive, words, cutReply, replyStarted, nativeMic, nativeSpeech, stopSpeaker: resources.stopSpeaker,
          };
          audioProcessorRef.current = processor;
          return processor;
        }
        // TASK-3385: the call acquires the mic itself and feeds the encoder
        // from THIS AudioContext. Left to itself opus-recorder opens a second
        // context; on Android that one could encode silence while this one's
        // meter showed the caller speaking (call after a call, Fold).
        const mic = resources.mic = await openCallMic(audioContext, {
          note: (fields) => diagnostics.note(fields),
          onHeadset: (headset) => useVoiceCallControls.getState().setHeadsetMic(headset),
        });
        if (signal.aborted) throw new Error("Voice startup cancelled");
        const opusRecorder = resources.opusRecorder = createMicOpusRecorder(audioContext.sampleRate, mobileOptimized, mic.node);
        opusRecorder.ondataavailable = (data: Uint8Array) => {
          if (signal.aborted) return;
          micDuration = opusRecorder.encodedSamplePosition / 48000;
          inputBuffer.push(data);
        };
        // A rejected start must reach the call UI, not become an unhandled
        // rejection after the UI has already declared the call connected.
        await audioContext.resume();
        if (signal.aborted) throw new Error("Voice startup cancelled");
        await opusRecorder.start();
        if (signal.aborted) throw new Error("Voice startup cancelled");
        resources.stopKeepAlive = keepCallAudioRunning([audioContext]);
        // Meter only, on the encoder's own input: the analyser is not
        // connected to the speakers.
        let micAnalyser: AnalyserNode | null = null;
        try {
          micAnalyser = resources.micAnalyser = audioContext.createAnalyser();
          micAnalyser.fftSize = 256;
          mic.node.connect(micAnalyser);
        } catch {
          micAnalyser = null;
        }

        const processor: AudioProcessor = {
          audioContext, opusRecorder, decoder, outputWorklet,
          inputAnalyser: outputAnalyser, outputAnalyser, mouthAnalyser, micAnalyser, inputBuffer,
          outputGain, stopVolume: resources.stopVolume, diagnostics,
          stopKeepAlive: resources.stopKeepAlive, words, cutReply, replyStarted, mic, stopSpeaker: resources.stopSpeaker,
        };
        audioProcessorRef.current = processor;
        return processor;
      } catch (error) {
        if (error instanceof PageAudioStopped) resources.diagnostics?.note({ pageAudioStopped: error.details });
        await disposeAudio(resources);
        throw error;
      } finally {
        if (pendingRef.current === attempt) pendingRef.current = null;
      }
    });
    pendingRef.current = attempt;
    return attempt.promise;
  }, [mobileOptimized, onOpusRecorded]);

  const shutdownAudio = useCallback(() => {
    // If permission/start is pending, let acquisition settle before releasing
    // its late stream. Never let the abandoned attempt become the next call.
    if (pendingRef.current) {
      pendingRef.current.abort.abort();
      pendingRef.current = null;
    }
    const processor = audioProcessorRef.current;
    audioProcessorRef.current = null;
    if (processor) {
      processor.opusRecorder.ondataavailable = () => {};
      void disposeAudio(processor);
    }
  }, []);

  /** TASK-4539: nothing more is heard or sent, at once and cheaply; shutdownAudio closes the rest. */
  const silence = useCallback(() => {
    const processor = audioProcessorRef.current;
    if (!processor) return;
    processor.opusRecorder.ondataavailable = () => {};
    processor.mic?.stream.getTracks().forEach((track) => { track.enabled = false; });
    processor.nativeMic?.stop();
    processor.stopVolume?.(); // so the volume can't come back
    if (processor.outputGain) processor.outputGain.gain.value = 0;
    processor.cutReply?.();
  }, []);

  const startInput = useCallback(() => {
    const processor = audioProcessorRef.current;
    if (!processor) throw new Error("Voice microphone is not ready");
    processor.inputBuffer.start();
  }, []);

  return { setupAudio, startInput, silence, shutdownAudio, audioProcessor: audioProcessorRef };
};
