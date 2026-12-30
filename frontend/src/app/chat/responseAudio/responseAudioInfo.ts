/** What is known about one reply's saved audio (TASK-1115). */
export type ResponseAudioStatus = "recording" | "finalized" | "partial" | "failed";

export interface ResponseAudioInfo {
  status: ResponseAudioStatus;
  durationMs: number | null;
  available: boolean;
}

const STATUSES: readonly ResponseAudioStatus[] = ["recording", "finalized", "partial", "failed"];

export function parseResponseAudio(raw: unknown): ResponseAudioInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!STATUSES.includes(r.status as ResponseAudioStatus)) return null;
  const duration = typeof r.duration_ms === "number" && Number.isFinite(r.duration_ms) ? r.duration_ms : null;
  return { status: r.status as ResponseAudioStatus, durationMs: duration, available: r.available === true };
}

/** A reply still being written has no saved id, so its speech goes by the prompt
 * it answers until the saved reply takes over (`adoptSavedReply`). */
export const LIVE_REPLY = "live-reply:";
export const liveReplyKey = (promptId?: string) => (promptId ? `${LIVE_REPLY}${promptId}` : undefined);

export function responseAudioUrl(messageId: string): string {
  return `/api/media/response-audio/${encodeURIComponent(messageId)}`;
}

/** Whether a reply's own whole recording can be played from storage. */
export const hasSavedAudio = (info: ResponseAudioInfo | null | undefined): boolean =>
  info?.status === "finalized" && info.available;

/** Whether a reply replays from the clip held in this tab: until its saved file is ready. */
export function playsKeptClip(
  s: { keptId: string | null }, messageId: string, info: ResponseAudioInfo | null | undefined,
): boolean {
  return s.keptId === messageId && !hasSavedAudio(info);
}

export interface PlaybackState {
  /** A spoken reply is streaming live in this tab. */
  liveActive: boolean;
  /** The user paused that live speech (synthesis and capture continue). */
  livePaused: boolean;
  /** The reply being replayed, playing or paused; null once it ends or is stopped. */
  activeId: string | null;
  /** Whose reply it is, for the composer's Stop. */
  activeBot: string | null;
  playing: boolean;
  /** Replay caught up with speech still arriving, and carries on with it. */
  waiting: boolean;
  durationSec: number;
  /** The saved reply being played whose word times are here. */
  savedWordsId: string | null;
  /** Seconds of the current live reply received so far (TASK-2452). */
  liveCapturedSec: number;
  /** Assistant message the live capture belongs to, once known. */
  liveMessageId: string | null;
  /** That capture is a bubble's Read aloud, not a streamed turn (TASK-3050). */
  liveBubble: boolean;
  /** Assistant message whose whole captured speech is held for replay (TASK-3786). */
  keptId: string | null;
  /** Live key -> saved id of a reply whose saved row isn't on screen yet. */
  savedIds: Record<string, string>;
}

export type ReplyPhase = "idle" | "playing" | "paused";
type PhaseState = Pick<PlaybackState, "activeId" | "playing" | "waiting" | "liveActive" | "livePaused" | "liveMessageId" | "liveCapturedSec">;

/** The reply sounding live, once its first audio is here. */
export const liveReply = (s: PhaseState): string | null => (s.liveActive && s.liveCapturedSec > 0 ? s.liveMessageId : null);

/** Whether a reply is being read, here and now. A reply still being written
 * goes by its live key, and is idle until its first sound. */
export function replyPhase(s: PhaseState, messageId: string | null | undefined): ReplyPhase {
  if (!messageId) return "idle";
  if (s.activeId === messageId) return s.playing || s.waiting ? "playing" : "paused";
  // A replay the user picked holds the live reply until it ends.
  if (liveReply(s) === messageId) return s.livePaused || s.playing ? "paused" : "playing";
  return "idle";
}

/** The reply whose text is marked: the one heard, else the one paused. */
export function engagedReply(s: PhaseState): string | null {
  return s.activeId && (s.playing || s.waiting) ? s.activeId : liveReply(s) ?? s.activeId;
}
