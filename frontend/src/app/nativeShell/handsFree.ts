/**
 * TASK-3383: the phone app's hands-free call. The bot's voice plays as media
 * (car or earbuds over A2DP, or the speaker, at media volume) and the phone's
 * own mic is read natively, so Android never enters call mode. The web mic
 * can't do this: on a phone with hardware echo cancelling, Chromium switches
 * to call mode for it (TASK-3382). With no echo cancelling, the mic is gated
 * while the bot speaks (half-duplex); tapping Stop talking interrupts.
 *
 * Chosen per device in the call settings ("Microphone": phone mic vs headset
 * mic). The default stays the headset mic, today's call mode: a Bluetooth car
 * or headset mic only works as a phone call.
 */
import { hasCapability, onShellEvent, shellCall, shellInfo } from "./nativeShell";

export const PHONE_MIC_KEY = "bawthub.shell.phoneMic";

export function loadPhoneMic(): boolean {
  try {
    return globalThis.localStorage?.getItem(PHONE_MIC_KEY) === "on";
  } catch {
    return false;
  }
}

export function savePhoneMic(on: boolean): void {
  try { globalThis.localStorage?.setItem(PHONE_MIC_KEY, on ? "on" : "off"); } catch { /* private mode */ }
}

/** Whether the call starting now is hands-free: the setting is on and this app build supports it. */
export async function handsFreeForThisCall(): Promise<boolean> {
  if (!loadPhoneMic()) return false;
  return hasCapability(await shellInfo(), "handsFree");
}

/** After the bot's audio stops, the mic stays gated this long (speaker and A2DP delay). */
export const ECHO_TAIL_MS = 700;

/** Half-duplex gate: the mic is closed while the bot speaks and for [ECHO_TAIL_MS] after. */
export function micGated(botSpeaking: boolean, lastBotAudioAt: number, now: number): boolean {
  return botSpeaking || now - lastBotAudioAt < ECHO_TAIL_MS;
}

const SOURCE_RATE = 24000;

/** base64 int16 mono at 24 kHz → Float32 at [rate] (linear resampling). */
export function decodeNativeFrame(pcm: string, rate: number): Float32Array {
  const bytes = Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0));
  const samples = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
  const ratio = SOURCE_RATE / rate;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio;
    const j = Math.floor(pos);
    const a = samples[j] ?? 0;
    const b = samples[Math.min(j + 1, samples.length - 1)] ?? a;
    out[i] = (a + (b - a) * (pos - j)) / 32768;
  }
  return out;
}

export interface NativeMicSource {
  node: AudioWorkletNode;
  stop: () => void;
}

/** Starts the native mic and returns an audio node carrying it, for the call's recorder. */
export async function startNativeMicSource(audioContext: AudioContext): Promise<NativeMicSource> {
  await audioContext.audioWorklet.addModule("/native-mic-processor.js");
  const node = new AudioWorkletNode(audioContext, "native-mic-processor", { numberOfInputs: 0, outputChannelCount: [1] });
  const off = onShellEvent<{ pcm?: string }>("callMic", (d) => {
    if (!d?.pcm) return;
    const frame = decodeNativeFrame(d.pcm, audioContext.sampleRate);
    node.port.postMessage(frame, [frame.buffer]);
  });
  const result = await shellCall<{ ok?: boolean; error?: string }>("callMicStart");
  if (!result?.ok) {
    off();
    node.disconnect();
    throw new Error(result?.error === "permission" ? "Microphone access failed. Allow the microphone for BawtHub and try again" : "The phone's microphone is busy");
  }
  return {
    node,
    stop: () => {
      off();
      void shellCall("callMicStop").catch(() => {});
      try { node.disconnect(); } catch { /* already detached */ }
    },
  };
}
