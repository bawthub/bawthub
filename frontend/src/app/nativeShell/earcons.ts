import type { ConversationPhase } from "@/app/useVoiceCallEngine";
import { shellCall } from "./nativeShell";
import { chimeOutput } from "./soundMode";

/**
 * TASK-2951: short sounds that tell a caller who can't look at the screen (in
 * the car) where the call is: connected, heard you, still thinking, your turn,
 * ended or failed. Speech itself needs no cue. Short recorded sounds, fetched
 * once and played with Web Audio through the call's audio route.
 */

export type Earcon = "connected" | "sent" | "thinking" | "yourTurn" | "ended" | "failed";

export interface CallSnapshot {
  inCall: boolean;
  isStarting: boolean;
  phase: ConversationPhase | null;
}

const BOT_TURN: ReadonlySet<ConversationPhase> = new Set(["waiting_llm", "streaming_text", "speaking_tts"]);

/** The cue for one change of call state, if it deserves one. */
export function earconFor(prev: CallSnapshot, next: CallSnapshot): Earcon | null {
  if (!prev.inCall && next.inCall) return "connected";
  if (prev.inCall && !next.inCall) return "ended";
  if (prev.isStarting && !next.isStarting && !next.inCall) return "failed";
  if (!next.inCall || prev.phase === next.phase) return null;
  if (next.phase === "waiting_llm") return "sent";
  if (next.phase === "listening" && prev.phase !== null && BOT_TURN.has(prev.phase)) return "yourTurn";
  return null;
}

/** First "thinking" tick after this long in waiting_llm, then every interval (doubled from 2.5 s: it rang too often). */
export const THINKING_AFTER_MS = 5000;

// Google's Material product sounds (CC BY 4.0, credited in
// public/third-party-notices/material-sounds.txt), peak-normalized, served
// from public/sounds/call/<earcon>.mp3. Gains keep them well under speech.
const GAIN: Record<Earcon, number> = {
  connected: 0.18,
  // Lands right as a fast reply arrives: the quietest full cue.
  sent: 0.12,
  thinking: 0.06,
  yourTurn: 0.14,
  ended: 0.18,
  failed: 0.18,
};

let ctx: AudioContext | null = null;
const buffers = new Map<Earcon, Promise<AudioBuffer | null>>();

function load(audio: AudioContext, earcon: Earcon): Promise<AudioBuffer | null> {
  let pending = buffers.get(earcon);
  if (!pending) {
    pending = fetch(`/sounds/call/${earcon}.mp3`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((data) => audio.decodeAudioData(data))
      .catch(() => {
        buffers.delete(earcon); // Try again next time, e.g. after the network returns.
        return null;
      });
    buffers.set(earcon, pending);
  }
  return pending;
}

/** Call settings › Status chimes, per device; on unless turned off. Off silences every cue. */
export const CHIMES_KEY = "bawthub.shell.chimes";

export function chimesEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(CHIMES_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setChimesEnabled(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(CHIMES_KEY, on ? "on" : "off");
  } catch {
    // Private mode: the switch lasts until the page reloads.
  }
}

/**
 * TASK-2966: each chime as a vibration, for a phone on vibrate: `[off, on, …]`
 * in ms. Same shapes as the sounds: two pulses for connected/ended, a long
 * double buzz for failed, one light tap for the thinking tick.
 */
export const HAPTICS: Record<Earcon, number[]> = {
  connected: [0, 40, 90, 60],
  sent: [0, 30],
  thinking: [0, 12],
  yourTurn: [0, 70],
  ended: [0, 60, 90, 40],
  failed: [0, 160, 110, 160],
};

export function playEarcon(earcon: Earcon): void {
  if (!chimesEnabled()) return;
  const output = chimeOutput();
  if (output === "none") return;
  if (output === "haptic") {
    void shellCall("haptic", { pattern: HAPTICS[earcon] }).catch(() => {});
    return;
  }
  const AC = typeof window === "undefined" ? undefined : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  if (!AC) return;
  try {
    ctx ??= new AC();
    if (ctx.state === "suspended") void ctx.resume();
    const audio = ctx;
    for (const e of Object.keys(GAIN) as Earcon[]) void load(audio, e); // Warm the rest of the set.
    void load(audio, earcon).then((buffer) => {
      if (!buffer) return;
      const amp = audio.createGain();
      amp.gain.value = GAIN[earcon];
      amp.connect(audio.destination);
      const src = audio.createBufferSource();
      src.buffer = buffer;
      src.connect(amp);
      src.start();
    });
  } catch {
    // No sound is better than a broken call.
  }
}

/**
 * Plays cues as the call state changes, plus a soft tick while the bot
 * thinks. Feed it every state change; returns the cleanup.
 */
export function createEarconPlayer(play: (e: Earcon) => void = playEarcon) {
  let prev: CallSnapshot = { inCall: false, isStarting: false, phase: null };
  let tick: ReturnType<typeof setTimeout> | null = null;
  const stopTick = () => {
    if (tick) clearTimeout(tick);
    tick = null;
  };
  const scheduleTick = () => {
    tick = setTimeout(() => {
      play("thinking");
      scheduleTick();
    }, THINKING_AFTER_MS);
  };
  return {
    update(next: CallSnapshot) {
      const cue = earconFor(prev, next);
      const thinking = next.inCall && next.phase === "waiting_llm";
      const wasThinking = prev.inCall && prev.phase === "waiting_llm";
      prev = next;
      if (cue) play(cue);
      if (thinking && !wasThinking) {
        stopTick();
        scheduleTick();
      } else if (!thinking) stopTick();
    },
    stop: stopTick,
  };
}
