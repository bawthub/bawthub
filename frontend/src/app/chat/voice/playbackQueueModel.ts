/**
 * TASK-3562: what the playback queue view shows, from the arbiter's state and
 * each live turn's timing. Pure, so the stuck rules are unit tested.
 *
 * "Stuck" marks a turn that is taking long: before the arbiter's own limits
 * end a playing one (ARRIVAL_GAP_MS, GRANT_TIMEOUT_MS), or once one has waited
 * a while with nothing playing ahead of it. The user can skip either. A waiting
 * turn whose bot's voice is down can't play at all and says so at once (TASK-4894).
 */
import type { ArbiterState, ArbiterTurnDetail, SkipReason } from "./outputArbiterTypes";

export const STUCK_GRANT_MS = 5_000;
export const STUCK_WAIT_MS = 60_000;

export interface QueueRow {
  key: string;
  botId: string;
  turnId: string;
  playing: boolean;
  /** Seconds shown on the row: playing for, or waited for. */
  seconds: number;
  /** Set when the row is stuck: what is wrong, in plain words. */
  stuck: string | null;
}

export interface QueueView {
  playing: QueueRow | null;
  waiting: QueueRow[];
  stuck: boolean;
  /** True while anything plays or waits: the chip shows only then. */
  active: boolean;
}

const secs = (ms: number) => Math.max(0, Math.floor(ms / 1000));

export function queueView(
  state: ArbiterState, detail: (key: string) => ArbiterTurnDetail | null, now: number, voiceDown: (botId: string) => boolean = () => false,
): QueueView {
  const row = (t: { key: string; botId: string; turnId: string }, playing: boolean): QueueRow => {
    const d = detail(t.key);
    let stuck: string | null = null;
    if (d && playing) {
      if (d.phase === "granting" && now - d.grantAt > STUCK_GRANT_MS) stuck = `waiting for the speaker for ${secs(now - d.grantAt)} s`;
      // A playing reply whose turn is still generating (tools, thinking) is
      // just quiet between sentences, not stuck; the arbiter's own gap limit
      // handles a real stall.
    } else if (!playing && !d?.hasAudio && voiceDown(t.botId)) {
      stuck = "voice is down";
    } else if (d && !state.speaking && now - d.startedAt > STUCK_WAIT_MS) {
      // TASK-3855: waiting behind a reply that is being read is the queue working.
      stuck = `waiting ${secs(now - d.startedAt)} s`;
    }
    return { ...t, playing, seconds: d ? secs(now - d.startedAt) : 0, stuck };
  };
  const playing = state.speaking ? row(state.speaking, true) : null;
  const waiting = state.queued.map((t) => row(t, false));
  return {
    playing,
    waiting,
    stuck: Boolean(playing?.stuck) || waiting.some((w) => w.stuck),
    active: Boolean(playing) || waiting.length > 0,
  };
}

const REASONS: Record<SkipReason, string> = {
  too_long: "reply too long",
  stalled: "audio stopped",
  read_aloud: "read-aloud took over",
  in_call: "call in progress",
  refused: "speaker busy",
  elsewhere: "playing on another device",
  skipped: "you skipped it",
  cleared: "cleared",
  muted: "muted",
  already_played: "already played",
};

export function skipReasonText(reason: SkipReason): string {
  return REASONS[reason] ?? reason;
}

/** "0:18" style for the playing row. */
export function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
