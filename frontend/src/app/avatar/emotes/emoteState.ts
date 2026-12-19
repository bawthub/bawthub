import type { ActiveStream } from "../../chat/stream/streamTypes";

/**
 * TASK-3574: manga-style marks (manpu) over the avatar's head, driven by the
 * bot's live turn. Each kind maps to one entry in the registry
 * (emoteRegistry.tsx); adding a mark is a new kind there plus its rule here.
 */
export type EmoteKind = "thinking" | "working";

/** The mark the live turn asks for right now, before pacing.
 *  - a tool is running → working (swirl)
 *  - the turn is under way but no reply text yet (started, reasoning,
 *    between tools) → thinking (bubble)
 *  - writing/speaking the reply, done or idle → none */
export function desiredEmote(stream: Pick<ActiveStream, "status" | "content" | "pendingActivity"> | null | undefined): EmoteKind | null {
  if (!stream || stream.status !== "streaming") return null;
  for (const calls of Object.values(stream.pendingActivity ?? {})) {
    if (calls.some(c => c.status === "pending")) return "working";
  }
  if (stream.content.trim()) return null;
  return "thinking";
}

/** A turn must want a mark this long before one appears, so quick replies show none. */
export const EMOTE_SHOW_DELAY_MS = 800;
/** Once shown, a mark stays at least this long, so quick tool calls don't flicker. */
export const EMOTE_MIN_HOLD_MS = 2000;

export interface EmotePacer {
  shown: EmoteKind | null;
  shownAt: number;
  /** When the current non-empty request started while nothing was shown. */
  wantedSince: number | null;
}

export function newEmotePacer(): EmotePacer {
  return { shown: null, shownAt: 0, wantedSince: null };
}

/** Speech wins: while the avatar speaks, no mark at all, at once,
 *  past any hold; afterwards a mark waits out the show delay again. */
export function silenceEmote(p: EmotePacer): null {
  p.shown = null;
  p.shownAt = 0;
  p.wantedSince = null;
  return null;
}

/** Advance the pacer to `now` with the turn's current request; returns the mark to draw. */
export function paceEmote(p: EmotePacer, desired: EmoteKind | null, now: number): EmoteKind | null {
  if (desired === p.shown) {
    if (desired === null) p.wantedSince = null;
    return p.shown;
  }
  if (p.shown !== null) {
    if (now - p.shownAt < EMOTE_MIN_HOLD_MS) return p.shown;
    p.shown = desired;
    p.shownAt = now;
    p.wantedSince = null;
    return p.shown;
  }
  // Nothing shown yet and a mark is wanted: wait out the show delay.
  if (p.wantedSince === null) p.wantedSince = now;
  if (now - p.wantedSince < EMOTE_SHOW_DELAY_MS) return null;
  p.shown = desired;
  p.shownAt = now;
  p.wantedSince = null;
  return p.shown;
}
