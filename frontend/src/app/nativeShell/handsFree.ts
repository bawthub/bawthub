/**
 * TASK-3383: the phone app's hands-free call. The bot's voice plays as media
 * (car or earbuds over A2DP, or the speaker, at media volume) and the phone's
 * own mic is read natively, so Android never enters call mode. The web mic
 * can't do this: on a phone with hardware echo cancelling, Chromium switches
 * to call mode for it (TASK-3382). With no echo cancelling, the mic is gated
 * while the bot speaks (half-duplex); tapping Stop talking interrupts.
 *
 * Chosen per device in the call settings ("Microphone": phone mic vs headset
 * mic). On Android the default is the headset mic, today's call mode: a
 * Bluetooth car or headset mic only works as a phone call. On iPhone it is the
 * phone mic: in the simulator iOS ends the web mic off screen (TASK-3966).
 */
import { hasCapability, onShellEvent, shellCall, type ShellInfo, shellInfo } from "./nativeShell";

export const PHONE_MIC_KEY = "bawthub.shell.phoneMic";

/** What was picked on this device, or this phone's default. */
export function phoneMicOn(info: Pick<ShellInfo, "platform"> | null): boolean {
  let picked: string | null = null;
  try { picked = globalThis.localStorage?.getItem(PHONE_MIC_KEY) ?? null; } catch { /* private mode */ }
  return picked === null ? info?.platform === "ios" : picked === "on";
}

export function savePhoneMic(on: boolean): void {
  try { globalThis.localStorage?.setItem(PHONE_MIC_KEY, on ? "on" : "off"); } catch { /* private mode */ }
}

/** Whether the call starting now is hands-free: the phone mic is on and this app build supports it. */
export async function handsFreeForThisCall(): Promise<boolean> {
  const info = await shellInfo();
  return hasCapability(info, "handsFree") && phoneMicOn(info);
}

/** After the bot's audio stops, the mic stays gated this long (speaker and A2DP delay). */
export const ECHO_TAIL_MS = 700;

/** Half-duplex gate: the mic is closed while the bot speaks and for [ECHO_TAIL_MS] after. */
export function micGated(botSpeaking: boolean, lastBotAudioAt: number, now: number): boolean {
  return botSpeaking || now - lastBotAudioAt < ECHO_TAIL_MS;
}

/**
 * TASK-3668: talking over the bot. The gate used to drop every mic frame while
 * the bot was heard, so speech during a reply never reached the call and an
 * utterance spanning the reply's end arrived cut off. Now the gate opens when
 * the mic is well above the bot's own echo: the echo is learned as the lowest
 * mic/bot level ratio seen while the bot plays (fast down, slow up), and the
 * caller must be [BARGE_IN_MARGIN]x above it and above [BARGE_IN_MIN_LEVEL] for
 * [BARGE_IN_SUSTAIN_MS]. Then the held pre-roll and live audio go to the server,
 * whose voice filter and level gate still drop the bot's own words, and a real
 * word interrupts the reply. The gate stays open [BARGE_IN_HOLD_MS] past the
 * last loud frame so the rest of the sentence isn't clipped.
 */
export const BARGE_IN_MARGIN = 4;
export const BARGE_IN_MIN_LEVEL = 0.02;
export const BARGE_IN_SUSTAIN_MS = 200;
export const BARGE_IN_HOLD_MS = 1500;
export const BARGE_IN_PREROLL_MS = 600;
/** Bot level envelope decay per ms, so the echo of a word still counts after the word (A2DP delay). */
const OUT_ENVELOPE_DECAY_PER_MS = 0.997;
const ECHO_RATIO_RISE = 0.02;

export interface BargeInState {
  echoRatio: number | null;
  outEnvelope: number;
  lastAt: number;
  loudSince: number | null;
  openUntil: number;
}

export function newBargeInState(): BargeInState {
  return { echoRatio: null, outEnvelope: 0, lastAt: 0, loudSince: null, openUntil: 0 };
}

/** One mic frame while the half-duplex gate is closed. Returns true when the caller is talking over the bot. */
export function bargeInStep(s: BargeInState, micLevel: number, outLevel: number, now: number): boolean {
  const dt = s.lastAt ? Math.max(0, now - s.lastAt) : 0;
  s.lastAt = now;
  s.outEnvelope = Math.max(outLevel, s.outEnvelope * Math.pow(OUT_ENVELOPE_DECAY_PER_MS, dt));
  const env = s.outEnvelope;
  const echoFloor = s.echoRatio === null ? Infinity : s.echoRatio * env * BARGE_IN_MARGIN;
  const loud = micLevel >= BARGE_IN_MIN_LEVEL && micLevel > echoFloor;
  if (loud) {
    s.loudSince ??= now;
    if (now - s.loudSince >= BARGE_IN_SUSTAIN_MS) s.openUntil = now + BARGE_IN_HOLD_MS;
  } else {
    s.loudSince = null;
  }
  // Learn the echo only while the gate is shut and the bot is clearly audible.
  if (now >= s.openUntil && env > 0.003 && !loud) {
    const ratio = micLevel / env;
    s.echoRatio = s.echoRatio === null || ratio < s.echoRatio
      ? ratio
      : s.echoRatio + (ratio - s.echoRatio) * ECHO_RATIO_RISE;
  }
  return now < s.openUntil;
}

/** Peak of an analyser's current window. */
export function analyserPeak(analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(buf);
  let peak = 0;
  for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
  return peak;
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
