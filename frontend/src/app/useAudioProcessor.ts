import { useRef, useCallback } from "react";
import type OpusRecorder from "opus-recorder";
import { createMicOpusRecorder, micTrackConstraints, releaseMicOpusRecorder } from "./micOpusRecorder";
import { keepCallAudioRunning, micSnapshot } from "./callAudioKeepAlive";
import { createOpusStartupBuffer } from "./opusStartupBuffer";
import { pushAvatarSpeech } from "./avatar/live/liveAvatarSink";
import { DECODER_RESAMPLE_QUALITY } from "./useRealtimeAudioOutput";
import { useVoiceCallControls } from "./voiceCallControls";
import { captureCallReplyFrame, setCallReplayVolume } from "./chat/callReplay";
import { startCallAudioDiagnostics, type CallAudioDiagnostics } from "./callAudioDiagnostics";
import { chooseCallInputDevice } from "./callInputDevice";
import { startNativeMicSource, type NativeMicSource } from "./nativeShell/handsFree";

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
  /** TASK-3383: the hands-free call's native phone mic, instead of getUserMedia. */
  nativeMic?: NativeMicSource;
  /** TASK-3385: the call's mic, owned here and fed to the encoder on audioContext. */
  micStream?: MediaStream;
  micSource?: MediaStreamAudioSourceNode;
}

async function disposeAudio(processor: Partial<AudioProcessor>) {
  useVoiceCallControls.getState().setHeadsetMic(false);
  processor.stopKeepAlive?.();
  processor.diagnostics?.stop();
  processor.inputBuffer?.stop();
  processor.nativeMic?.stop();
  // stop() releases capture, but close() is also needed for the recorder's
  // OWN AudioContext/encoder. Otherwise repeated calls leak audio resources.
  if (processor.opusRecorder) {
    await releaseMicOpusRecorder(processor.opusRecorder);
    try { await processor.opusRecorder.close(); } catch { /* continue cleanup */ }
  }
  processor.micStream?.getTracks().forEach((t) => { try { t.stop(); } catch { /* already stopped */ } });
  try { processor.micSource?.disconnect(); } catch { /* already detached */ }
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

  const setupAudio = useCallback((handsFree = false): Promise<AudioProcessor> => {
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
          mic: () => resources.opusRecorder ? micSnapshot({
            audioContext, stream: resources.micStream, encodedSamplePosition: resources.opusRecorder.encodedSamplePosition,
          }) : null,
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
          resampleQuality: DECODER_RESAMPLE_QUALITY,
        });

        const inputBuffer = resources.inputBuffer = createOpusStartupBuffer(onOpusRecorded);
        if (handsFree) {
          // TASK-3383: the phone's own mic, read natively; Android stays out of call mode.
          await audioContext.resume();
          const nativeMic = resources.nativeMic = await startNativeMicSource(audioContext);
          if (attempt.cancelled) throw new Error("Voice startup cancelled");
          const opusRecorder = resources.opusRecorder = createMicOpusRecorder(audioContext.sampleRate, mobileOptimized, "default", nativeMic.node);
          opusRecorder.ondataavailable = (data: Uint8Array) => {
            if (attempt.cancelled) return;
            micDuration = opusRecorder.encodedSamplePosition / 48000;
            inputBuffer.push(data);
          };
          await opusRecorder.start();
          if (attempt.cancelled) throw new Error("Voice startup cancelled");
          diagnostics.note({ handsFree: true });
          const micAnalyser = resources.micAnalyser = audioContext.createAnalyser();
          micAnalyser.fftSize = 256;
          nativeMic.node.connect(micAnalyser);
          resources.stopKeepAlive = keepCallAudioRunning([audioContext]);
          const processor: AudioProcessor = {
            audioContext, opusRecorder, decoder, outputWorklet,
            inputAnalyser: outputAnalyser, outputAnalyser, micAnalyser, inputBuffer,
            outputGain, stopVolume: resources.stopVolume, diagnostics,
            stopKeepAlive: resources.stopKeepAlive, nativeMic,
          };
          audioProcessorRef.current = processor;
          return processor;
        }
        const input = await chooseCallInputDevice();
        if (attempt.cancelled) throw new Error("Voice startup cancelled");
        diagnostics.note({ inputs: input.inputs, chosenInput: input.deviceId === "default" ? "default" : "bluetooth" });
        // TASK-3385: the call acquires the mic itself and feeds the encoder
        // from THIS AudioContext. Left to itself opus-recorder opens a second
        // context; on Android that one could encode silence while this one's
        // meter showed the caller speaking (call after a call, Fold).
        const openMic = (deviceId: string) =>
          navigator.mediaDevices.getUserMedia({ audio: micTrackConstraints(deviceId) });
        // Only a Bluetooth input is ever chosen exactly (callInputDevice.ts).
        let headset = input.deviceId !== "default";
        let stream: MediaStream;
        try {
          stream = await openMic(input.deviceId);
        } catch (error) {
          // The Bluetooth mic is requested exactly; if the phone refuses it,
          // the call still starts on the default mic.
          if (input.deviceId === "default" || attempt.cancelled) throw error;
          diagnostics.note({ bluetoothInputFailed: String((error as Error)?.name ?? error) });
          headset = false;
          stream = await openMic("default");
        }
        resources.micStream = stream;
        if (attempt.cancelled) throw new Error("Voice startup cancelled");
        const micSource = resources.micSource = audioContext.createMediaStreamSource(stream);
        const opusRecorder = resources.opusRecorder = createMicOpusRecorder(
          audioContext.sampleRate, mobileOptimized, headset ? input.deviceId : "default", micSource,
        );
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
        useVoiceCallControls.getState().setHeadsetMic(headset);
        resources.stopKeepAlive = keepCallAudioRunning([audioContext]);
        // Meter only, on the encoder's own source: the analyser is not
        // connected to the speakers.
        let micAnalyser: AnalyserNode | null = null;
        try {
          micAnalyser = resources.micAnalyser = audioContext.createAnalyser();
          micAnalyser.fftSize = 256;
          micSource.connect(micAnalyser);
        } catch {
          micAnalyser = null;
        }

        const processor: AudioProcessor = {
          audioContext, opusRecorder, decoder, outputWorklet,
          inputAnalyser: outputAnalyser, outputAnalyser, micAnalyser, inputBuffer,
          outputGain, stopVolume: resources.stopVolume, diagnostics,
          stopKeepAlive: resources.stopKeepAlive, micStream: stream, micSource,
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
