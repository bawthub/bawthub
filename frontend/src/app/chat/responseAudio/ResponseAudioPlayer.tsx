/**
 * Replay control for one spoken reply (TASK-1115): play/pause, scrub and
 * time, from the saved audio. Never re-synthesizes. Renders nothing for
 * replies that were not spoken.
 *
 * TASK-2618: a slim one-row bar directly under the reply bubble, exactly as
 * wide as it: small round button, thin custom track (a transparent native
 * range on top keeps keyboard, screen-reader and touch seeking) and compact time.
 */
import React, { useEffect } from "react";
import type { BotColorPalette } from "@/lib/botColorUtils";
import {
  pauseResponseAudio,
  playResponseAudio,
  reconcileHistoryAudio,
  setLivePaused,
  seekLiveSpeech,
  seekResponseAudio,
  useResponseAudio,
  type ResponseAudioInfo,
} from "./responseAudioStore";

export function formatAudioTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** One 28px row under the bubble at its width. The fixed min width is a real
 *  intrinsic size, so a short reply's shrink-to-fit bubble widens to fit a
 *  usable track (a percentage minimum contributes nothing there). */
const ROW_CLASS = "response-audio mt-1 flex h-7 w-full min-w-[15rem] items-center gap-2";
const TIME_CLASS = "shrink-0 whitespace-nowrap text-caption leading-none tabular-nums text-white/60";

function PlayIcon({ paused }: { paused: boolean }) {
  return paused ? (
    <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden><path d="M2.5 1.2v7.6L8.8 5z" fill="currentColor" /></svg>
  ) : (
    <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden>
      <rect x="2" y="1.5" width="2.2" height="7" rx="0.5" fill="currentColor" />
      <rect x="5.8" y="1.5" width="2.2" height="7" rx="0.5" fill="currentColor" />
    </svg>
  );
}

export function RoundButton({ label, paused, onClick }: { label: string; paused: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full bg-white/15 text-white/90 transition-colors hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
    >
      <PlayIcon paused={paused} />
    </button>
  );
}

/** Thin track: empty, arrived (slightly brighter) and played (bot color) layers.
 *  3px at rest, 5px with a 12px handle on hover, drag or keyboard focus. The
 *  invisible native range on top owns input. `arrived` is the fraction of the
 *  track that has audio; saved and live replies have audio across the whole track. */
export function SeekTrack({ at, max, arrived = 1, disabled, fill, onSeek }: {
  at: number;
  max: number;
  arrived?: number;
  disabled?: boolean;
  fill: string;
  onSeek: (sec: number) => void;
}) {
  const top = Math.max(max, 0.01);
  const pct = Math.min(100, Math.max(0, (at / top) * 100));
  const arrivedPct = Math.min(100, Math.max(pct, arrived * 100));
  const engaged = "group-hover/seek:opacity-100 group-active/seek:opacity-100 [input:focus-visible~div_&]:opacity-100";
  return (
    <div className="group/seek relative flex h-6 min-w-0 flex-1 items-center">
      {/* The range comes first so the track can follow its keyboard focus with
          sibling selectors; a :has() group here made every keystroke restyle
          the whole page (TASK-3277). z-10 keeps it on top for pointer input. */}
      <input
        type="range"
        aria-label="Seek reply audio"
        min={0}
        max={top}
        step={0.1}
        value={Math.min(at, top)}
        disabled={disabled}
        onChange={(e) => onSeek(Number(e.currentTarget.value))}
        className="peer/seek absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
      />
      <div aria-hidden className="relative h-[3px] w-full rounded-full bg-white/[0.12] transition-[height] duration-150 group-hover/seek:h-[5px] group-active/seek:h-[5px] peer-focus-visible/seek:h-[5px] motion-reduce:transition-none">
        <div className="absolute inset-y-0 left-0 rounded-full bg-white/25" style={{ width: `${arrivedPct}%` }} />
        <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${pct}%`, background: fill }} />
        <div
          className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-0 shadow transition-opacity ${engaged}`}
          style={{ left: `${pct}%`, background: fill }}
        />
      </div>
    </div>
  );
}

export function ResponseAudioPlayer({ messageId, initial, palette, latest = true }: {
  messageId?: string | null;
  initial?: ResponseAudioInfo | null;
  palette?: BotColorPalette | null;
  /** TASK-2746: only the newest reply keeps saved audio. */
  latest?: boolean;
}) {
  const live = useResponseAudio((s) => (messageId ? s.byId[messageId] : undefined));
  const isActive = useResponseAudio((s) => !!messageId && s.activeId === messageId);
  const playing = useResponseAudio((s) => isActive && s.playing);
  const position = useResponseAudio((s) => (isActive ? s.positionSec : 0));
  const elementDuration = useResponseAudio((s) => (isActive ? s.durationSec : 0));
  const notice = useResponseAudio((s) => (isActive ? s.notice : null));

  const livePaused = useResponseAudio((s) => s.livePaused);
  // Only the reply actually arriving live may seek its captured speech (TASK-2452).
  const isLive = useResponseAudio((s) => s.liveActive && !!messageId && s.liveMessageId === messageId);
  const capturedSec = useResponseAudio((s) => (isLive ? s.liveCapturedSec : 0));
  // TASK-3050: the footer's Read aloud (any reply, any bot) gets the live bar
  // while it reads, and while a seek plays its captured audio.
  const bubbleRead = useResponseAudio((s) => s.liveBubble && !!messageId && s.liveMessageId === messageId)
    && (isLive || isActive);

  // History is folded in on every load: it repairs a stale "recording".
  useEffect(() => {
    if (messageId && initial) reconcileHistoryAudio(messageId, initial);
  }, [messageId, initial]);

  const info = live && !(live.status === "recording" && initial && initial.status !== "recording")
    && !(initial?.available && !live.available)
    ? live
    : initial ?? live ?? null;
  if (!messageId || (!info && !bubbleRead)) return null;
  // TASK-2746: older replies, and any reply whose recording failed or was
  // cut off, are read in full by the footer's Read aloud button instead.
  // A bar still playing stays until it is stopped.
  if (info && !isActive && !isLive && (!latest || info.status === "failed" || info.status === "partial" || (info.status !== "recording" && !info.available))) {
    return null;
  }

  // Played part in the bot's color: its light accent stays legible on the dark pane.
  const fill = palette?.accentColor ?? "rgba(255,255,255,0.85)";
  const noticeNode = notice
    ? <span role="status" className="min-w-0 truncate text-caption leading-none text-amber-200/70">{notice}</span>
    : null;

  if (bubbleRead || !info || info.status === "recording") {
    // Still being spoken: pause/resume the live speech, or seek within what
    // has arrived so far (TASK-2452). Full replay opens once it's saved.
    const replaying = isActive; // a seek moved this reply onto the replay element
    if (!isLive && !replaying) {
      return (
        <div className={ROW_CLASS} data-testid="response-audio-live">
          <span className={TIME_CLASS}>Saving audio…</span>
        </div>
      );
    }
    const paused = replaying ? !playing : livePaused;
    const toggle = () => {
      if (replaying) return playing ? pauseResponseAudio() : void playResponseAudio(messageId);
      setLivePaused(!livePaused);
    };
    const edge = Math.max(capturedSec, replaying ? elementDuration : 0);
    const at = replaying ? position : edge;
    return (
      <div className={ROW_CLASS} data-testid="response-audio-live">
        <RoundButton label={paused ? "Resume speech" : "Pause speech"} paused={paused} onClick={toggle} />
        <SeekTrack
          at={Math.min(at, edge)}
          max={edge}
          fill={fill}
          disabled={edge <= 0 || (!isLive && !replaying)}
          onSeek={(sec) => {
            if (isLive) seekLiveSpeech(messageId, sec);
            else seekResponseAudio(messageId, sec);
          }}
        />
        <span className={TIME_CLASS}>{formatAudioTime(at)} / {formatAudioTime(edge)}</span>
        {noticeNode}
      </div>
    );
  }
  if (info.status === "failed" || !info.available) {
    return (
      <div className={ROW_CLASS}>
        <span className={TIME_CLASS}>Audio not saved</span>
      </div>
    );
  }

  const duration = elementDuration || (info.durationMs ?? 0) / 1000;
  return (
    <div className={ROW_CLASS} data-testid="response-audio">
      <RoundButton
        label={playing ? "Pause reply audio" : "Play reply audio"}
        paused={!playing}
        onClick={() => (playing ? pauseResponseAudio() : void playResponseAudio(messageId))}
      />
      <SeekTrack
        at={Math.min(position, duration || position)}
        max={duration}
        fill={fill}
        onSeek={(sec) => seekResponseAudio(messageId, sec)}
      />
      <span className={TIME_CLASS}>
        {formatAudioTime(position)} / {formatAudioTime(duration)}
        {info.status === "partial" ? " · partial" : ""}
      </span>
      {noticeNode}
    </div>
  );
}
