import { useRef, useCallback } from "react";
import type OpusRecorder from "opus-recorder";
import { createMicOpusRecorder, releaseMicOpusRecorder } from "./micOpusRecorder";
import { createOpusStartupBuffer } from "./opusStartupBuffer";

const getAudioWorkletNode = async (audioContext: AudioContext, name: string) => {
  try {
    return new AudioWorkletNode(audioContext, name);
  } catch {
    await audioContext.audioWorklet.addModule(`/${name}.js`);
    return new AudioWorkletNode(audioContext, name, {});
  }
};

export interface AudioProcessor {
  audioContext: AudioContext;
  opusRecorder: OpusRecorder;
  decoder: DecoderWorker;
  outputWorklet: AudioWorkletNode;
  inputAnalyser: AnalyserNode;
  outputAnalyser: AnalyserNode;
  /** TASK-2785: taps the caller's mic for the bar's level meter; null if unavailable. */
  micAnalyser: AnalyserNode | null;
  inputBuffer: ReturnType<typeof createOpusStartupBuffer>;
}

async function disposeAudio(processor: Partial<AudioProcessor>) {
  processor.inputBuffer?.stop();
  // stop() releases capture, but close() is also needed for the recorder's
  // OWN AudioContext/encoder. Otherwise repeated calls leak audio resources.
  if (processor.opusRecorder) {
    await releaseMicOpusRecorder(processor.opusRecorder);
    try { await processor.opusRecorder.close(); } catch { /* continue cleanup */ }
  }
  try { processor.outputWorklet?.disconnect(); } catch { /* already detached */ }
  try { processor.micAnalyser?.disconnect(); } catch { /* already detached */ }
  processor.decoder?.terminate();
  if (processor.audioContext?.state !== "closed") {
    await processor.audioContext?.close().catch(() => {});
  }
}

export const useAudioProcessor = (
  onOpusRecorded: (chunk: Uint8Array) => void,
  options?: { mobileOptimized?: boolean },
) => {
  const audioProcessorRef = useRef<AudioProcessor | null>(null);
  const pendingRef = useRef<{ cancelled: boolean; promise: Promise<AudioProcessor> } | null>(null);
  const mobileOptimized = options?.mobileOptimized ?? false;

  const setupAudio = useCallback((): Promise<AudioProcessor> => {
    if (pendingRef.current) return pendingRef.current.promise;
    const existing = audioProcessorRef.current;
    if (existing && existing.audioContext.state !== "closed") return Promise.resolve(existing);
    audioProcessorRef.current = null;

    const attempt = { cancelled: false, promise: null as unknown as Promise<AudioProcessor> };
    // Defer initialization so pendingRef owns the attempt even if acquisition
    // throws synchronously. Every allocation belongs to this attempt only.
    attempt.promise = Promise.resolve().then(async () => {
      const resources: Partial<AudioProcessor> = {};
      try {
        if (existing) await disposeAudio(existing);
        if (attempt.cancelled) throw new Error("Voice startup cancelled");
        const audioContext = resources.audioContext = new AudioContext();
        const outputWorklet = resources.outputWorklet = await getAudioWorkletNode(audioContext, "audio-output-processor");
        outputWorklet.connect(audioContext.destination);
        const outputAnalyser = resources.outputAnalyser = audioContext.createAnalyser();
        outputAnalyser.fftSize = mobileOptimized ? 256 : 1024;
        outputWorklet.connect(outputAnalyser);
        resources.inputAnalyser = outputAnalyser;

        const decoder = resources.decoder = new Worker("/decoderWorker.min.js");
        let micDuration = 0;
        decoder.onmessage = (event: MessageEvent<unknown>) => {
          const payload = event.data;
          if (!payload || !Array.isArray(payload)) return;
          outputWorklet.port.postMessage({ frame: payload[0], type: "audio", micDuration });
        };
        decoder.postMessage({
          command: "init",
          bufferLength: (960 * audioContext.sampleRate) / 24000,
          decoderSampleRate: 24000,
          outputBufferSampleRate: audioContext.sampleRate,
          resampleQuality: 0,
        });

        const inputBuffer = resources.inputBuffer = createOpusStartupBuffer(onOpusRecorded);
        const opusRecorder = resources.opusRecorder = createMicOpusRecorder(audioContext.sampleRate, mobileOptimized);
        opusRecorder.ondataavailable = (data: Uint8Array) => {
          if (attempt.cancelled) return;
          micDuration = opusRecorder.encodedSamplePosition / 48000;
          inputBuffer.push(data);
        };
        // A rejected start must reach the call UI, not become an unhandled
        // rejection after the UI has already declared the call connected.
        await audioContext.resume();
        if (attempt.cancelled) throw new Error("Voice startup cancelled");
        await opusRecorder.start();
        if (attempt.cancelled) throw new Error("Voice startup cancelled");
        // Meter only: the analyser is not connected to the speakers.
        let micAnalyser: AnalyserNode | null = null;
        try {
          if (opusRecorder.stream) {
            micAnalyser = resources.micAnalyser = audioContext.createAnalyser();
            micAnalyser.fftSize = 256;
            audioContext.createMediaStreamSource(opusRecorder.stream).connect(micAnalyser);
          }
        } catch {
          micAnalyser = null;
        }

        const processor: AudioProcessor = {
          audioContext, opusRecorder, decoder, outputWorklet,
          inputAnalyser: outputAnalyser, outputAnalyser, micAnalyser, inputBuffer,
        };
        audioProcessorRef.current = processor;
        return processor;
      } catch (error) {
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
      pendingRef.current.cancelled = true;
      pendingRef.current = null;
    }
    const processor = audioProcessorRef.current;
    audioProcessorRef.current = null;
    if (processor) {
      processor.opusRecorder.ondataavailable = () => {};
      void disposeAudio(processor);
    }
  }, []);

  const startInput = useCallback(() => {
    const processor = audioProcessorRef.current;
    if (!processor) throw new Error("Voice microphone is not ready");
    processor.inputBuffer.start();
  }, []);

  return { setupAudio, startInput, shutdownAudio, audioProcessor: audioProcessorRef };
};
