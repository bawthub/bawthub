import type { ConversationPhase } from "@/app/useVoiceCallEngine";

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

/** First "thinking" tick after this long in waiting_llm, then every interval. */
export const THINKING_AFTER_MS = 2500;

type Tone = [frequency: number, startS: number, lengthS: number];

const TONES: Record<Earcon, { tones: Tone[]; gain: number; type: OscillatorType }> = {
  connected: { tones: [[523, 0, 0.12], [784, 0.13, 0.16]], gain: 0.18, type: "sine" },
  sent: { tones: [[880, 0, 0.06]], gain: 0.12, type: "sine" },
  thinking: { tones: [[440, 0, 0.05]], gain: 0.06, type: "sine" },
  yourTurn: { tones: [[660, 0, 0.09]], gain: 0.12, type: "sine" },
  ended: { tones: [[784, 0, 0.12], [523, 0.13, 0.18]], gain: 0.18, type: "sine" },
  failed: { tones: [[220, 0, 0.14], [220, 0.2, 0.14]], gain: 0.16, type: "triangle" },
};

let ctx: AudioContext | null = null;

export function playEarcon(earcon: Earcon): void {
  const AC = typeof window === "undefined" ? undefined : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  if (!AC) return;
  try {
    ctx ??= new AC();
    if (ctx.state === "suspended") void ctx.resume();
    const { tones, gain, type } = TONES[earcon];
    const now = ctx.currentTime + 0.01;
    for (const [frequency, start, length] of tones) {
      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      osc.type = type;
      osc.frequency.value = frequency;
      // Short attack and release so tones don't click.
      amp.gain.setValueAtTime(0, now + start);
      amp.gain.linearRampToValueAtTime(gain, now + start + 0.01);
      amp.gain.setValueAtTime(gain, now + start + length - 0.03);
      amp.gain.linearRampToValueAtTime(0, now + start + length);
      osc.connect(amp).connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + length + 0.01);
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
