import type { ConversationPhase } from "@/app/useVoiceCallEngine";
import { shellCall } from "./nativeShell";
import { chimeOutput } from "./soundMode";

/**
 * TASK-2951: short sounds that tell a caller who can't look at the screen (in
 * the car) where the call is: connected, heard you, still thinking, your turn,
 * ended or failed. Speech itself needs no cue. Tones are made with Web Audio,
 * so nothing is downloaded, and play through the call's audio route.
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

/** One chime note: pitch, start and how long it rings out, in seconds. */
type Note = [frequency: number, startS: number, ringS: number];

// One soft set of chimes: sine notes from one major key (C), each with a gentle
// attack and a bell-like fade instead of a flat beep. Gains sit well under
// speech, since a pure tone at a voice's peak sounds much louder than the voice.
const CHIMES: Record<Earcon, { notes: Note[]; gain: number }> = {
  connected: { notes: [[523, 0, 0.45], [784, 0.12, 0.6]], gain: 0.05 },
  // Lands right as a fast reply arrives: the quietest full chime.
  sent: { notes: [[659, 0, 0.4]], gain: 0.025 },
  thinking: { notes: [[440, 0, 0.3]], gain: 0.012 },
  yourTurn: { notes: [[784, 0, 0.45]], gain: 0.03 },
  ended: { notes: [[784, 0, 0.45], [523, 0.12, 0.7]], gain: 0.05 },
  failed: { notes: [[392, 0, 0.4], [330, 0.16, 0.7]], gain: 0.05 },
};

const ATTACK_S = 0.015;
/** A quiet octave above each note gives the bell colour; it fades faster. */
const OVERTONE = 0.2;

let ctx: AudioContext | null = null;

function ring(audio: AudioContext, frequency: number, at: number, ringS: number, gain: number): void {
  const amp = audio.createGain();
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.exponentialRampToValueAtTime(gain, at + ATTACK_S);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + ringS);
  amp.connect(audio.destination);
  const osc = audio.createOscillator();
  osc.type = "sine";
  osc.frequency.value = frequency;
  osc.connect(amp);
  osc.start(at);
  osc.stop(at + ringS + 0.02);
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
    const { notes, gain } = CHIMES[earcon];
    const now = ctx.currentTime + 0.01;
    for (const [frequency, start, ringS] of notes) {
      ring(ctx, frequency, now + start, ringS, gain);
      ring(ctx, frequency * 2, now + start, ringS * 0.5, gain * OVERTONE);
    }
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
