import type { ConversationPhase } from "@/lib/wire/voice";
import { followSpeaker } from "@/app/audioDevices";
import { useVoiceCallControls } from "@/app/voiceCallControls";
import { shellCall } from "@/lib/nativeShell";
import { appTakesSound, connectNativeSpeech, nativeSpeechAvailable, newSpeechContext } from "./nativeSpeech";
import { chimeOutput } from "./soundMode";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

/**
 * TASK-4101: a call's sounds. It connects, ends or fails with one each, and a
 * soft tone now and then says the bot is still working while nobody speaks.
 * Another says a turn failed and no answer comes, while the call goes on.
 * They are the only sign of it: the call itself never says so in words.
 */
export type Earcon = "connected" | "working" | "ended" | "failed" | "no-reply";

export interface CallSnapshot {
  inCall: boolean;
  isStarting: boolean;
  phase: ConversationPhase | null;
  /** The call is over because it dropped or could not go on. */
  failed?: boolean;
  /** The bot's voice is coming out of the speakers. */
  botSpeaking?: boolean;
  /** The failure tone played for this turn, so nothing says the bot still works on it. */
  turnFailed?: boolean;
  /** What the caller has been heard saying. */
  heard?: string;
}

const BOT_TURN: ReadonlySet<ConversationPhase> = new Set(["waiting_llm", "streaming_text", "speaking_tts"]);

/** The cue for one change of call state, if it deserves one. */
export function earconFor(prev: CallSnapshot, next: CallSnapshot): Earcon | null {
  if (!prev.inCall && next.inCall) return "connected";
  if (prev.inCall && !next.inCall) return next.failed ? "failed" : "ended";
  if (prev.isStarting && !next.isStarting && !next.inCall) return "failed";
  return null;
}

/** The first working tone comes this long after the last voice, so a quick answer has none. */
export const WORKING_AFTER_MS = 1500;
/** From the start of one working tone to the start of the next. */
export const WORKING_EVERY_MS = 10_000;
/** A tone still ringing when somebody speaks fades out over this. */
const FADE_S = 0.2;

/** The files are stored 20 dB up, where MP3 keeps their quiet detail. This is the
 *  level they were made for, well under the bot's voice. */
const LEVEL = 0.1;

let ctx: AudioContext | null = null;
/** TASK-4506: iOS doesn't play the page's own sound during a phone call the app makes, so there the app plays
 *  these, beside the bot's voice: a call stops saved replies, which leaves their stream free. */
let appInput: Promise<AudioNode> | null = null;
const buffers = new Map<Earcon, Promise<AudioBuffer | null>>();

function audio(): AudioContext | null {
  const AC = typeof window === "undefined" ? undefined : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  if (!AC) return null;
  if (!ctx) {
    ctx = nativeSpeechAvailable() ? newSpeechContext() : new AC();
    followSpeaker(ctx);
    if (nativeSpeechAvailable()) {
      appInput = connectNativeSpeech(ctx, "saved").then((speech) => speech.input);
      appInput.catch(() => { ctx = null; }); // Set up again next time.
    }
  }
  if (ctx.state !== "running") void ctx.resume().catch(() => {});
  return ctx;
}

function load(on: AudioContext, earcon: Earcon): Promise<AudioBuffer | null> {
  let pending = buffers.get(earcon);
  if (!pending) {
    pending = fetch(`/sounds/call/${earcon}.mp3`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((data) => on.decodeAudioData(data))
      .catch(() => {
        buffers.delete(earcon); // Try again next time, e.g. after the network returns.
        return null;
      });
    buffers.set(earcon, pending);
  }
  return pending;
}

/** Fetches the sounds while the call is being placed, so none comes late. */
export function prepareEarcons(): void {
  if (!chimesEnabled() || chimeOutput() !== "sound") return;
  try {
    const on = audio();
    if (on) for (const earcon of Object.keys(HAPTICS) as Earcon[]) void load(on, earcon);
  } catch {
    // No sound is better than a broken call.
  }
}

/** Call settings › Call sounds, per device; on unless turned off. Off silences every cue. */
export function chimesEnabled(): boolean {
  return readDevicePreference(DEVICE_PREF_KEYS.callChimes) !== "off";
}

export function setChimesEnabled(on: boolean): void {
  writeDevicePreference(DEVICE_PREF_KEYS.callChimes, on ? "on" : "off");
  for (const tell of chimeListeners) tell();
}

const chimeListeners = new Set<() => void>();
/** Told when Call sounds changes in this window: the bot can change it while the menu is open. */
export function onChimesChange(tell: () => void): () => void {
  chimeListeners.add(tell);
  return () => { chimeListeners.delete(tell); };
}

/** Call settings › Working tone, on the account; NativeShellBridge keeps this copy current. */
let workingTone = true;
export function setWorkingTone(on: boolean): void {
  workingTone = on;
}

/** Whether the settings let this cue play, as a sound or a vibration. */
function cueEnabled(earcon: Earcon): boolean {
  return chimesEnabled() && (earcon !== "working" || workingTone);
}

/**
 * TASK-2966: each cue as a vibration, for a phone on vibrate: `[off, on, …]`
 * in ms. Two pulses for connected and ended, a long double buzz for failed,
 * one light tap for working, one dull bump for a turn that failed.
 */
export const HAPTICS: Record<Earcon, number[]> = {
  connected: [0, 40, 90, 60],
  working: [0, 12],
  ended: [0, 60, 90, 40],
  failed: [0, 160, 110, 160],
  "no-reply": [0, 90],
};

/** Plays one cue; returns what fades it out early. */
export function playEarcon(earcon: Earcon): () => void {
  let stopped = false;
  let fade = () => {};
  const stop = () => {
    if (stopped) return;
    stopped = true;
    fade();
  };
  const output = chimeOutput();
  if (!cueEnabled(earcon) || output === "none") return stop;
  if (output === "haptic") {
    void shellCall("haptic", { pattern: HAPTICS[earcon] }).catch(() => {});
    return stop;
  }
  try {
    const on = audio();
    if (!on) return stop;
    void (async () => {
      const buffer = await load(on, earcon);
      if (!buffer || stopped) return;
      const output = appInput ? await appInput : on.destination;
      if (appInput) {
        if (!(await appTakesSound("saved")) || stopped) return;
        await on.resume(); // the call interrupts it
      }
      if (stopped) return;
      const amp = on.createGain();
      // The call's volume turns the bot down, so its sounds go down with it.
      const level = LEVEL * useVoiceCallControls.getState().volume;
      amp.gain.value = level;
      amp.connect(output);
      const src = on.createBufferSource();
      src.buffer = buffer;
      src.connect(amp);
      src.start();
      fade = () => {
        const now = on.currentTime;
        amp.gain.setValueAtTime(level, now);
        amp.gain.linearRampToValueAtTime(0, now + FADE_S);
        src.stop(now + FADE_S);
      };
    })().catch(() => {});
  } catch {
    // No sound is better than a broken call.
  }
  return stop;
}

/**
 * Plays the cues as the call changes, and the working tone while the bot has
 * the turn and nobody is speaking: before its answer, and again whenever it
 * goes quiet in the middle of one. Feed it every change (`silent` for one that
 * should pass without a cue); returns the cleanup.
 */
export function createEarconPlayer(play: (e: Earcon) => (() => void) | void = playEarcon) {
  let prev: CallSnapshot = { inCall: false, isStarting: false, phase: null };
  let working = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fade: (() => void) | void;
  const stop = () => {
    clearTimeout(timer);
    fade?.();
    fade = undefined;
    working = false;
  };
  const ring = () => {
    fade = play("working");
    timer = setTimeout(ring, WORKING_EVERY_MS);
  };
  return {
    update(next: CallSnapshot, silent = false) {
      const cue = silent ? null : earconFor(prev, next);
      const callerSpoke = Boolean(next.heard) && next.heard !== prev.heard;
      prev = next;
      const quiet = next.inCall && next.phase !== null && BOT_TURN.has(next.phase) && !next.botSpeaking && !next.turnFailed;
      if (working && (!quiet || callerSpoke)) stop();
      if (cue) play(cue);
      if (quiet && !working) {
        working = true;
        timer = setTimeout(ring, WORKING_AFTER_MS);
      }
    },
    stop,
  };
}
