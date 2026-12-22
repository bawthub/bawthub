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

/** Speech is announced when a turn starts, maybe minutes before it says anything:
 * a running reply has no bar until its first sound. */
export const awaitsFirstSound = (s: Pick<PlaybackState, "liveMessageId" | "liveCapturedSec">, id: string | null | undefined) =>
  !!id?.startsWith(LIVE_REPLY) && s.liveMessageId === id && !s.liveCapturedSec;

export function responseAudioUrl(messageId: string): string {
  return `/api/media/response-audio/${encodeURIComponent(messageId)}`;
}

/** Whether a reply replays from the clip held in this tab: always when it was
 * stopped early, otherwise only until its saved file is ready. */
export function playsKeptClip(
  s: { keptId: string | null; keptCut: boolean }, messageId: string, info: ResponseAudioInfo | null | undefined,
): boolean {
  return s.keptId === messageId && (s.keptCut || !info?.available);
}

export interface PlaybackState {
  /** A spoken reply is streaming live in this tab. */
  liveActive: boolean;
  /** The user paused that live speech (synthesis and capture continue). */
  livePaused: boolean;
  activeId: string | null;
  playing: boolean;
  positionSec: number;
  durationSec: number;
  notice: string | null;
  /** Seconds of the current live reply received so far (TASK-2452). */
  liveCapturedSec: number;
  /** Assistant message the live capture belongs to, once known. */
  liveMessageId: string | null;
  /** That capture is a bubble's Read aloud, not a streamed turn (TASK-3050). */
  liveBubble: boolean;
  /** Assistant message whose captured speech is held for replay (TASK-3786). */
  keptId: string | null;
  keptSec: number;
  /** Stopped early: the clip holds only what was heard, and wins over the saved file. */
  keptCut: boolean;
  /** Replies whose speech started, here or on another page, after that clip ended. */
  spokenSinceKept: string[];
  /** Live key -> saved id of a reply whose saved row isn't on screen yet. */
  savedIds: Record<string, string>;
}
