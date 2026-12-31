import { notify } from "@/lib/notifications/notify";

/** How long after a reply starts to report whether it is audible (TASK-3402). */
export const PLAYBACK_CHECK_MS = 1500;
/** A reply whose audio hasn't started is checked again until this long after turn start. */
export const PLAYBACK_GIVE_UP_MS = 30_000;

export type PlaybackState = "playing" | "blocked" | "hidden" | "pending" | "suppressed" | "claimed-elsewhere" | "no-audio" | "queued" | "skipped" | "silent";

/** This many frames in with none reaching the speaker: they don't decode (TASK-5068). */
const SILENT_AFTER_FRAMES = 5;

/** What the page's speech pipeline looks like at the check. */
export interface PlaybackSnapshot {
  /** Frames are being dropped (stop, error, or a refused lock). */
  suppressed: boolean;
  /** The lock hasn't answered or the output pipeline isn't built: frames wait. */
  pending: boolean;
  contextState: AudioContextState | string;
  visibility: DocumentVisibilityState | string;
  /** The output is held on purpose (a replay or pause owns it). */
  held: boolean;
  /** TASK-3547: this turn's place in the page's output queue (OutputArbiter.phaseOf). */
  queue?: string;
  /** TASK-3547: frames the page wrote to its speaker output since this turn started. */
  written?: number;
}

/** Where a reply's audio is at the check; "playing" is the only audible state. */
export function playbackState(s: PlaybackSnapshot & { claimedElsewhere?: boolean }): PlaybackState {
  if (s.claimedElsewhere) return "claimed-elsewhere";
  if (s.suppressed) return "suppressed";
  // TASK-3547: frames reaching the page are not audio reaching the speaker;
  // a turn the queue holds or skipped is not playing.
  if (s.queue?.startsWith("skipped")) return "skipped";
  if (s.queue && s.queue !== "playing" && s.queue !== "untracked" && s.queue !== "finished") return "queued";
  if (s.pending) return "pending";
  if (!s.held && s.contextState !== "running") return "blocked";
  if (s.visibility === "hidden") return "hidden";
  return "playing";
}

type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (id: unknown) => void };
const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/**
 * One report per reply, always: PLAYBACK_CHECK_MS after turn_start (or after
 * its first audio frame arrives, up to PLAYBACK_GIVE_UP_MS) the page
 * tells the voice backend what happened to the reply's audio, with frame
 * counts, so "no log line" never means "never checked".
 */
export class PlaybackCheck {
  private turnId: string | null = null;
  private timer: unknown = null;
  received = 0;
  played = 0;
  /** Another page or a call took this reply's audio. */
  elsewhere = false;

  constructor(private readonly timers: Timers = realTimers) {}

  /** A reply started; `held`: its output is held on purpose. Returns `held`. */
  start(turnId: string | null, held: boolean, snapshot: () => PlaybackSnapshot, ws: () => WebSocket | null): boolean {
    this.cancel();
    this.turnId = turnId;
    this.received = 0;
    this.played = 0;
    this.elsewhere = false;
    let waited = 0;
    const check = () => {
      this.timer = null;
      waited += PLAYBACK_CHECK_MS;
      const state = playbackState({ ...snapshot(), claimedElsewhere: this.elsewhere });
      // No audio yet: the server is still synthesizing; judge it once frames arrive.
      if (this.received === 0 && !this.elsewhere && state !== "suppressed" && waited < PLAYBACK_GIVE_UP_MS) {
        this.timer = this.timers.set(check, PLAYBACK_CHECK_MS);
        return;
      }
      // TASK-3468: with no frames there is nothing the browser could have
      // refused; a long silent turn leaves our own idle suspend in place, which
      // must not read as "blocked".
      const noFrames = this.received === 0 && state !== "suppressed" && state !== "claimed-elsewhere";
      const snap = snapshot();
      const silent = state === "playing" && !snap.held && snap.written === 0 && this.received >= SILENT_AFTER_FRAMES;
      report(ws(), this.turnId, noFrames ? "no-audio" : silent ? "silent" : state, this.received, this.played, { queue: snap.queue, written: snap.written });
    };
    this.timer = this.timers.set(check, PLAYBACK_CHECK_MS);
    return held;
  }

  cancel(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }
}

/** Send the report; a blocked output also tells the user how to fix it. */
export function report(
  ws: WebSocket | null, turnId: string | null, state: PlaybackState, received: number, played: number,
  extra: { queue?: string; written?: number } = {},
): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    const detail = {
      ...(extra.queue !== undefined ? { queue: extra.queue } : {}),
      ...(extra.written !== undefined ? { frames_written: extra.written } : {}),
    };
    ws.send(JSON.stringify({ type: "playback", state, turn_id: turnId, frames_received: received, frames_played: played, ...detail }));
  }
  if (state === "blocked") {
    notify.warning("This reply can't play: the browser is blocking audio here. Click anywhere on the page to turn it on.", { dedupeKey: "speech-audio-blocked" });
  }
}
