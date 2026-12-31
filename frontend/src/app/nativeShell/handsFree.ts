/**
 * TASK-3383: the phone app's hands-free call. The bot's voice plays as media
 * (car or earbuds over A2DP, or the speaker, at media volume) and the phone's
 * own mic is read natively, so Android never enters call mode. The web mic
 * can't do this: on a phone with hardware echo cancelling, Chromium switches
 * to call mode for it (TASK-3382). With no echo cancelling, the mic is gated
 * while the bot speaks (half-duplex); tapping Stop talking interrupts.
 *
 * Chosen per device in the call settings ("Call type": Phone call or
 * Hands-free). On Android the default is a phone call: a Bluetooth car or
 * headset mic only works in one. On iPhone it is hands-free: in the simulator
 * iOS ends the web mic off screen (TASK-3966).
 */
import { hasCapability, onShellEvent, shellCall, type ShellInfo, shellInfo } from "@/lib/nativeShell";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { appAnswer, type PlacedCall, stopInApp } from "./phoneCall";
import { addAudioWorklet } from "../audioWorklet";

/** What was picked on this device, or this phone's default. */
export function phoneMicOn(info: Pick<ShellInfo, "platform"> | null): boolean {
  const picked = readDevicePreference(DEVICE_PREF_KEYS.phoneMic);
  return picked === null ? info?.platform === "ios" : picked === "on";
}

export function savePhoneMic(on: boolean): void {
  writeDevicePreference(DEVICE_PREF_KEYS.phoneMic, on ? "on" : "off");
}

/**
 * Whether the call starting now is hands-free: the phone mic is on and this app build supports it.
 * An iPhone app that makes it a phone call (`systemCall`) always reads the mic itself, a car's or
 * headset's too: iOS gives the page a silent mic, and silences the page, during one (TASK-4083).
 */
export async function handsFreeForThisCall(): Promise<boolean> {
  const info = await shellInfo();
  return hasCapability(info, "handsFree") && (hasCapability(info, "systemCall") || phoneMicOn(info));
}

/** After the bot's audio stops, the mic stays gated this long (speaker and A2DP delay). */
export const ECHO_TAIL_MS = 700;

/** Half-duplex gate: the mic is closed while the bot speaks and for [ECHO_TAIL_MS] after. */
export function micGated(botSpeaking: boolean, lastBotAudioAt: number, now: number): boolean {
  return botSpeaking || now - lastBotAudioAt < ECHO_TAIL_MS;
}

/**
 * TASK-4338: whether the call plays on a Bluetooth headset's or car's own call link, on iPhone. That device
 * cancels its own echo, so the mic is never gated there: the server tells the caller from the bot, as on any
 * other call. iOS ends the id of a music-only device (a speaker, with the phone's own mic) in "-tacl"; that
 * one stays gated. Android's hands-free call always plays as music.
 */
export function routeCancelsEcho(platform: ShellInfo["platform"] | undefined, route: { id: string; type: string } | null): boolean {
  return platform === "ios" && route?.type === "bluetooth" && !route.id.toLowerCase().endsWith("-tacl");
}

/**
 * TASK-3668: talking over the bot. The gate used to drop every mic frame while
 * the bot was heard, so speech during a reply never reached the call and an
 * utterance spanning the reply's end arrived cut off. Now the gate opens when
 * the mic is well above the bot's own echo: the echo is learned as a mic/bot
 * level ratio while the bot plays (fast down, slow up), and the caller must be
 * [BARGE_IN_MARGIN]x above it and above [BARGE_IN_MIN_LEVEL] for
 * [BARGE_IN_SUSTAIN_MS]; a dip between syllables takes back half its length
 * instead of starting over (TASK-4338). Then the held pre-roll and live audio go to the server,
 * whose voice filter and level gate still drop the bot's own words, and a real
 * word interrupts the reply. The gate stays open [BARGE_IN_HOLD_MS] past the
 * last loud frame so the rest of the sentence isn't clipped.
 *
 * TASK-3966: the mic hears a word up to [ECHO_DELAY_MS] after it is played, so
 * levels are never compared at one instant: at a reply's first word that read as
 * "no echo at all", and the gate then took every word for the caller.
 */
export const BARGE_IN_MARGIN = 4;
export const BARGE_IN_MIN_LEVEL = 0.02;
export const BARGE_IN_SUSTAIN_MS = 200;
export const BARGE_IN_HOLD_MS = 1500;
export const BARGE_IN_PREROLL_MS = 600;
/** The longest an echo takes to come back through the mic (speaker, native mic frames, A2DP). */
export const ECHO_DELAY_MS = 400;
/** Levels kept: a stretch of the bot's speech plus the time its echo takes. */
const LEVELS_MS = ECHO_DELAY_MS + 200;
const ECHO_RATIO_RISE = 0.02;
/** While the mic is loud: slow enough not to learn the caller, but a volume turned up mid-reply is still learned. */
const ECHO_RATIO_RISE_LOUD = 0.002;
/** Below this the bot is between words, which says nothing about its echo. */
const BOT_AUDIBLE = 0.02;

export interface BargeInState {
  echoRatio: number | null;
  /** The last [LEVELS_MS], oldest first. */
  levels: { at: number; mic: number; out: number }[];
  /** Loud time so far, less half of each dip. Null when quiet. */
  loudMs: number | null;
  openUntil: number;
  /** Sound over the bot that hasn't opened the gate, for the call log (see [heldTalk]). */
  held: { since: number; last: number; mic: number; needed: number } | null;
}

export function newBargeInState(): BargeInState {
  return { echoRatio: null, levels: [], loudMs: null, openUntil: 0, held: null };
}

/**
 * The echo's mic/bot ratio, from the start of the kept levels: its echo has
 * arrived by now, so the loudest mic level since is at least that echo. Null
 * when that stretch is missing, or quieter than what followed.
 */
function echoRatioNow(levels: BargeInState["levels"], now: number): number | null {
  if (!levels.length || now - levels[0].at < ECHO_DELAY_MS) return null;
  let early = 0, out = 0, mic = 0;
  for (const l of levels) {
    if (now - l.at >= ECHO_DELAY_MS) early = Math.max(early, l.out);
    out = Math.max(out, l.out);
    mic = Math.max(mic, l.mic);
  }
  return early >= BOT_AUDIBLE && early >= out / 2 ? mic / early : null;
}

/**
 * The held pages to send when the gate opens: all of them when the caller talks
 * over the bot. When it opens because the reply ended, the earlier ones still
 * hold the echo of its last word.
 */
export function heldToSend<T extends { at: number }>(held: T[], gate: "open" | "barge", lastBotAudioAt: number): T[] {
  return gate === "barge" ? held : held.filter((p) => p.at - lastBotAudioAt >= ECHO_DELAY_MS);
}

/** One mic frame while the half-duplex gate is closed. Returns true when the caller is talking over the bot. */
export function bargeInStep(s: BargeInState, micLevel: number, outLevel: number, now: number): boolean {
  const sinceLast = s.levels.length ? now - s.levels[s.levels.length - 1].at : 0;
  // Nothing was heard for a while (muted, or on a headset): that time wasn't loud.
  if (sinceLast > LEVELS_MS) s.loudMs = null;
  s.levels.push({ at: now, mic: micLevel, out: outLevel });
  while (now - s.levels[0].at > LEVELS_MS) s.levels.shift();
  // The bot starts again after a silence: the volume may have changed since, so its echo is learned afresh.
  // TASK-4142: not while the caller is already talking. Their voice would be learned as its echo, and they
  // would then have to be [BARGE_IN_MARGIN]x louder than themselves.
  const before = s.levels.slice(0, -1);
  if (outLevel >= BOT_AUDIBLE && before.every((l) => l.out < BOT_AUDIBLE)
    && !before.some((l) => now - l.at < LEVELS_MS - ECHO_DELAY_MS && l.mic >= BARGE_IN_MIN_LEVEL)) s.echoRatio = null;
  const loudestOut = s.levels.reduce((peak, l) => Math.max(peak, l.out), 0);
  const echoFloor = s.echoRatio === null ? Infinity : s.echoRatio * loudestOut * BARGE_IN_MARGIN;
  const loud = micLevel >= BARGE_IN_MIN_LEVEL && micLevel > echoFloor;
  if (loud) {
    s.loudMs = s.loudMs === null ? 0 : s.loudMs + sinceLast;
    if (s.loudMs >= BARGE_IN_SUSTAIN_MS) s.openUntil = now + BARGE_IN_HOLD_MS;
  } else if (s.loudMs !== null) {
    s.loudMs = Math.min(s.loudMs, BARGE_IN_SUSTAIN_MS) - sinceLast / 2;
    if (s.loudMs <= 0) s.loudMs = null;
  }
  const ratio = echoRatioNow(s.levels, now);
  if (ratio !== null) {
    s.echoRatio = s.echoRatio === null || ratio < s.echoRatio
      ? ratio
      : s.echoRatio + (ratio - s.echoRatio) * (loud || now < s.openUntil ? ECHO_RATIO_RISE_LOUD : ECHO_RATIO_RISE);
  }
  return now < s.openUntil;
}

/** A quiet stretch this long ends what the caller was saying. */
const HELD_END_MS = 500;
/** Shorter sounds are bumps and clicks. */
const HELD_MIN_MS = 300;

/**
 * TASK-4083: what the gate held back, for the call log; call it after [bargeInStep]. Counts sound at least
 * twice the bot's echo, half what opens the gate. Returns how long it was held once the gate opens
 * (`opened`), or once it stops without opening it.
 */
export function heldTalk(
  s: BargeInState, micLevel: number, now: number, open: boolean,
): { opened: boolean; heldMs: number; mic: number; needed: number } | null {
  const loudestOut = s.levels.reduce((peak, l) => Math.max(peak, l.out), 0);
  // As it was when they started: talking that doesn't open the gate is learned as echo, and raises it.
  const needed = s.held?.needed ?? Math.max(BARGE_IN_MIN_LEVEL, (s.echoRatio ?? 0) * loudestOut * BARGE_IN_MARGIN);
  if (micLevel >= BARGE_IN_MIN_LEVEL && micLevel >= needed / 2) {
    s.held = { since: s.held?.since ?? now, last: now, mic: Math.max(s.held?.mic ?? 0, micLevel), needed };
  }
  const { held } = s;
  if (!held || (!open && now - held.last < HELD_END_MS)) return null;
  s.held = null;
  const heldMs = (open ? now : held.last) - held.since;
  return open || heldMs >= HELD_MIN_MS ? { opened: open, heldMs, mic: held.mic, needed: held.needed } : null;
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

/** The longest a call waits for its mic's first sound in audio that runs. The iPhone restarts a stopped mic within 5 s, and as the app returns. */
export const FIRST_FRAME_SECONDS = 10;
/** Long enough to answer the phone's question about the microphone. */
const MIC_ANSWER_MS = 60_000;
/** How often sound from the phone's mic asks the page's stopped audio to run again. */
const RESUME_EVERY_MS = 1_000;

/** How long the page's audio may stay stopped, on screen, while the phone's mic already sends sound. */
export const PAGE_AUDIO_SECONDS = 3;

/** The call was hung up before its mic opened: nothing went wrong, so nothing is reported. */
export class CallGivenUp extends Error {
  constructor() { super("Voice startup cancelled"); }
}

/** TASK-4862: the phone's mic works, but iOS keeps the page's audio stopped. New audio may still run. */
export class PageAudioStopped extends Error {
  constructor(readonly details: { state: string; frames: number; resume: string }) {
    super("The phone didn't let BawtHub use its audio. Close BawtHub from the app switcher, open it again and call");
  }
}

export interface NativeMicSource {
  /** Loads the node that carries the mic into the page's audio. What the mic heard before that comes out of it first. */
  connect: () => Promise<AudioWorkletNode>;
  /**
   * Settles once sound arrives: an iPhone says the mic started while echo cancelling still restarts it, and
   * the call would show as connected with nobody listening (TASK-4506). Fails when none does, or once the
   * call was given up. `readyMs`: how long the mic took once asked for; `at`: when it was heard.
   */
  heard: Promise<{ readyMs: number; at: number }>;
  stop: () => void;
}

/**
 * Asks for the native mic at once and keeps what it hears, so the page's audio can be built meanwhile
 * (TASK-4537). `place` puts the phone call first; the mic is asked for as soon as that was asked for, and
 * the app opens it once iOS hands over the audio. `onSound`: each time the mic sends sound, which goes on
 * while the app is off screen, where the page's own timers slow down.
 */
export function startNativeMicSource(
  audioContext: AudioContext, signal: AbortSignal, place?: () => Promise<PlacedCall>, onSound?: () => void,
): NativeMicSource {
  let node: AudioWorkletNode | null = null;
  let early: Float32Array[] = [];
  let resumedAt = 0;
  let frames = 0;
  /** The last answer to a resume, for the call's log: iOS may never give one. */
  let resumeResult = "no answer";
  const resume = () => {
    if (Date.now() - resumedAt < RESUME_EVERY_MS) return;
    resumedAt = Date.now();
    audioContext.resume().then(() => { resumeResult = "done"; }, (error) => { resumeResult = String(error); });
  };
  /** The page's audio ran while the mic sent sound. */
  let ran = false;
  let asked = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let soundArrived = () => {};
  const firstFrame = new Promise<void>((resolve) => { soundArrived = resolve; });
  let fail: (error: Error) => void = () => {};
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  const off = onShellEvent<{ pcm?: string }>("callMic", (d) => {
    if (!d?.pcm) return;
    onSound?.();
    frames++;
    if (audioContext.state === "running") {
      ran = true;
      soundArrived();
    } else {
      // A page resumed while its app was in the background stays interrupted, with nothing to say so later (TASK-4536).
      resume();
    }
    const frame = decodeNativeFrame(d.pcm, audioContext.sampleRate);
    if (node) node.port.postMessage({ samples: frame, early: !ran }, [frame.buffer]);
    else early.push(frame);
  });
  // At once when the call is given up, so it can't close the next call's mic later.
  const stop = () => {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener("abort", stop);
    clearInterval(timer);
    off();
    early = [];
    if (asked) void stopInApp("callMicStop", "The app may still have the mic open. Close BawtHub to turn it off.");
    try { node?.disconnect(); } catch { /* already detached */ }
    fail(new CallGivenUp());
  };
  signal.addEventListener("abort", stop);

  const open = async () => {
    const call = await place?.();
    // An app that iOS stopped answers neither: the phone call's shorter limit says so first.
    call?.on.catch(fail);
    if (stopped) throw new CallGivenUp();
    asked = true;
    const askedAt = Date.now();
    const result = await appAnswer(Promise.race([shellCall<{ ok?: boolean; error?: string }>("callMicStart"), failed]), MIC_ANSWER_MS);
    if (stopped || result?.error === "cancelled") throw new CallGivenUp();
    if (!result?.ok) {
      throw new Error(result?.error === "permission" ? "Microphone access failed. Allow the microphone for BawtHub and try again" : "The phone's microphone is busy");
    }
    // Counted in seconds the page ran, so an app iOS paused still has time for its mic when it returns (TASK-4536).
    let seconds = 0;
    let stoppedSeconds = 0;
    timer = setInterval(() => {
      // Off screen iOS stops the audio itself, and it comes back with the app.
      const blocked = frames > 0 && audioContext.state !== "running" && document.visibilityState === "visible";
      stoppedSeconds = blocked ? stoppedSeconds + 1 : 0;
      if (stoppedSeconds >= PAGE_AUDIO_SECONDS) {
        fail(new PageAudioStopped({ state: audioContext.state, frames, resume: resumeResult }));
      }
      if (++seconds >= FIRST_FRAME_SECONDS) fail(new Error("The phone's microphone didn't start. Try calling again"));
    }, 1_000);
    await firstFrame;
    clearInterval(timer);
    const at = Date.now();
    return { readyMs: at - askedAt, at };
  };
  const heard = Promise.race([open(), failed]).catch((error) => {
    stop();
    throw error;
  });
  heard.catch(() => {}); // the caller may still be building its audio

  return {
    connect: async () => {
      await addAudioWorklet(audioContext, "native-mic-processor");
      if (stopped) return heard.then(() => { throw new CallGivenUp(); });
      node = new AudioWorkletNode(audioContext, "native-mic-processor", { numberOfInputs: 0, outputChannelCount: [1] });
      for (const frame of early) node.port.postMessage({ samples: frame, early: true }, [frame.buffer]);
      early = [];
      return node;
    },
    heard,
    stop,
  };
}
