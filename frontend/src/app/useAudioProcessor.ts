import { useRef, useCallback } from "react";
import type OpusRecorder from "opus-recorder";
import { createMicOpusRecorder, releaseMicOpusRecorder } from "./micOpusRecorder";
import { keepCallAudioRunning, micSnapshot } from "./callAudioKeepAlive";
import { createOpusStartupBuffer } from "./opusStartupBuffer";
import { pushAvatarSpeech } from "./avatar/live/liveAvatarSink";
import { useVoiceCallControls } from "./voiceCallControls";
import { captureCallReplyFrame, setCallReplayVolume } from "./chat/callReplay";
import { startCallAudioDiagnostics, type CallAudioDiagnostics } from "./callAudioDiagnostics";
import { chooseCallInputDevice } from "./callInputDevice";

const getAudioWorkletNode = async (
  audioContext: AudioContext,
  name: string,
  options: AudioWorkletNodeOptions = {},
) => {
  try {
    return new AudioWorkletNode(audioContext, name, options);
  } catch {
    await audioContext.audioWorklet.addModule(`/${name}.js`);
    return new AudioWorkletNode(audioContext, name, options);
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
  /** TASK-2863: call volume stage between the output worklet and the speakers. */
  outputGain?: GainNode;
  stopVolume?: () => void;
  /** TASK-2884: call-audio diagnostics reported to /api/clog. */
  diagnostics?: CallAudioDiagnostics;
  /** TASK-2884: resumes the call's audio after a headset route change. */
  stopKeepAlive?: () => void;
}

async function disposeAudio(processor: Partial<AudioProcessor>) {
  useVoiceCallControls.getState().setHeadsetMic(false);
  processor.stopKeepAlive?.();
  processor.diagnostics?.stop();
  processor.inputBuffer?.stop();
  // stop() releases capture, but close() is also needed for the recorder's
  // OWN AudioContext/encoder. Otherwise repeated calls leak audio resources.
  if (processor.opusRecorder) {
    await releaseMicOpusRecorder(processor.opusRecorder);
    try { await processor.opusRecorder.close(); } catch { /* continue cleanup */ }
  }
  processor.stopVolume?.();
  try { processor.outputWorklet?.disconnect(); } catch { /* already detached */ }
  try { processor.outputGain?.disconnect(); } catch { /* already detached */ }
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
        const outputWorklet = resources.outputWorklet = await getAudioWorkletNode(audioContext, "audio-output-processor", {
          // TASK-2949: 240 ms default still chopped the first word of call replies.
          processorOptions: { initialBufferMs: 400 },
        });
        // TASK-2863: the call's volume slider drives this gain (meters stay pre-gain).
        const outputGain = resources.outputGain = audioContext.createGain();
        outputGain.gain.value = useVoiceCallControls.getState().volume;
        outputWorklet.connect(outputGain);
        outputGain.connect(audioContext.destination);
        resources.stopVolume = useVoiceCallControls.subscribe((s) => {
          outputGain.gain.setValueAtTime(s.volume, audioContext.currentTime);
          setCallReplayVolume(s.volume);
        });
        setCallReplayVolume(useVoiceCallControls.getState().volume);
        const outputAnalyser = resources.outputAnalyser = audioContext.createAnalyser();
        outputAnalyser.fftSize = mobileOptimized ? 256 : 1024;
        outputWorklet.connect(outputAnalyser);
        resources.inputAnalyser = outputAnalyser;
        const diagnostics = resources.diagnostics = startCallAudioDiagnostics({
          audioContext, outputGain, outputAnalyser, mobileOptimized,
          mic: () => micSnapshot(resources.opusRecorder as unknown as Parameters<typeof micSnapshot>[0]),
          micAnalyser: () => resources.micAnalyser,
        });
        outputWorklet.port.onmessage = (event: MessageEvent<unknown>) => diagnostics.workletStatus(event.data);

        const decoder = resources.decoder = new Worker("/decoderWorker.min.js");
        let micDuration = 0;
        decoder.onmessage = (event: MessageEvent<unknown>) => {
          const payload = event.data;
          if (!payload || !Array.isArray(payload)) return;
          if (payload[0] instanceof Float32Array) captureCallReplyFrame(payload[0], audioContext.sampleRate);
          // Live avatar (TASK-2825): it plays this speech in sync with the face.
          if (payload[0] instanceof Float32Array && pushAvatarSpeech(payload[0], audioContext.sampleRate)) {
            diagnostics.frameDecoded(payload[0], true);
            return;
          }
          if (payload[0] instanceof Float32Array) diagnostics.frameDecoded(payload[0], false);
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
        const input = await chooseCallInputDevice();
        if (attempt.cancelled) throw new Error("Voice startup cancelled");
        diagnostics.note({ inputs: input.inputs, chosenInput: input.deviceId === "default" ? "default" : "bluetooth" });
        const makeRecorder = (deviceId: string) => {
          const recorder = resources.opusRecorder = createMicOpusRecorder(audioContext.sampleRate, mobileOptimized, deviceId);
          recorder.ondataavailable = (data: Uint8Array) => {
            if (attempt.cancelled) return;
            micDuration = recorder.encodedSamplePosition / 48000;
            inputBuffer.push(data);
          };
          return recorder;
        };
        let opusRecorder = makeRecorder(input.deviceId);
        // Only a Bluetooth input is ever chosen exactly (callInputDevice.ts).
        let headset = input.deviceId !== "default";
        // A rejected start must reach the call UI, not become an unhandled
        // rejection after the UI has already declared the call connected.
        await audioContext.resume();
        if (attempt.cancelled) throw new Error("Voice startup cancelled");
        try {
          await opusRecorder.start();
        } catch (error) {
          // The Bluetooth mic is requested exactly; if the phone refuses it,
          // the call still starts on the default mic.
          if (input.deviceId === "default" || attempt.cancelled) throw error;
          diagnostics.note({ bluetoothInputFailed: String((error as Error)?.name ?? error) });
          try { await opusRecorder.close(); } catch { /* replaced below */ }
          headset = false;
          opusRecorder = makeRecorder("default");
          await opusRecorder.start();
        }
        if (attempt.cancelled) throw new Error("Voice startup cancelled");
        useVoiceCallControls.getState().setHeadsetMic(headset);
        resources.stopKeepAlive = keepCallAudioRunning([
          audioContext, (opusRecorder as unknown as { audioContext?: AudioContext }).audioContext,
        ]);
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
          outputGain, stopVolume: resources.stopVolume, diagnostics,
          stopKeepAlive: resources.stopKeepAlive,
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
