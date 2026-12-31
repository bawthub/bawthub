"use client";

import React from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Lightbulb, Maximize2, X } from "lucide-react";
import { ReasoningBody } from "./ReasoningBody";
import { REASONING_BODY_BASE_CLASS } from "./reasoningBodyStyle";
import { useNow } from "@/lib/useNow";
import { useTouchDevice } from "../viewport/useTouchDevice";
import { LATE_FOLD_POLICY } from "../viewport/contentFloor";
import { transcriptOf, whenAboveView } from "../viewport/whenAboveView";

/**
 * TASK-3102 r5: each thought is its own row in the reply's step block, where
 * it happened.
 *  - While this thought is being written it is open and grows at body size.
 *  - When the bot moves on it folds in place to "Thought · 12 s" plus its
 *    first two lines; tapping opens or folds just this thought.
 *  - In Auto it folds to one faint line instead, once it is above the visible
 *    area; while any of it can be seen it stays open (TASK-3962).
 *  - On touch, "Expand" opens a full-height sheet.
 */

const BODY_CLASS = `${REASONING_BODY_BASE_CLASS} text-body leading-[1.55] !text-white/90`;
// A thought the reader reopened is there to be read: full strength, not dimmed.
const MARKER_BODY_CLASS = `${REASONING_BODY_BASE_CLASS} text-body !leading-[1.5] !text-[#bcc9dd] !opacity-100 [&_[data-reasoning-segment]]:opacity-100`;

// ---- per-run memory: the pane remounts when a run moves or scrolls away ----
// A run is its place in its turn; its opening text, which only grows while it
// streams, tells apart replies that share a turn.
type RunState = {
  index: number; head: string; anchor: string; startedAt: number; endedAt?: number;
  lingerUntil?: number;
  /** Seen being written, so its time is known. */
  timed?: boolean;
  /** The reader's own open or close, on Auto (TASK-3962) and Min (TASK-4956). */
  picked?: boolean;
};
const HEAD_LENGTH = 40;
const TURN_MEMORY_LIMIT = 500;
const runsByTurn = new Map<string, RunState[]>();
function runFor(turn: string, index: number, reasoning: string): RunState {
  const head = reasoning.slice(0, HEAD_LENGTH);
  const list = runsByTurn.get(turn) ?? [];
  const known = list.find((r) => r.index === index && head.startsWith(r.head));
  if (known) return known;
  const twin = list.filter((r) => r.index === index).length;
  const fresh: RunState = { index, head, anchor: `tool:thought:${turn}:${index}${twin ? `:${twin}` : ""}`, startedAt: Date.now() };
  runsByTurn.delete(turn);
  runsByTurn.set(turn, [...list, fresh]);
  if (runsByTurn.size > TURN_MEMORY_LIMIT) runsByTurn.delete(runsByTurn.keys().next().value!);
  return fresh;
}

/** TASK-3125: how long a finished thought stays open so it can be read:
 *  about 1 s per 15 words, at least 10 s, at most 15 s. */
export function lingerMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(15_000, Math.max(10_000, Math.round((words / 15) * 1000)));
}

function rememberLinger(run: RunState, until: number) { run.lingerUntil = until; }

function rememberPick(run: RunState, open: boolean) { run.picked = open; }

/** Keeps the run's opening text current, and its time once it has ended. A
 *  thought loaded from history was never timed, so it gets no made-up time. */
function trackRun(run: RunState, reasoning: string, streaming: boolean) {
  run.head = reasoning.slice(0, HEAD_LENGTH);
  if (streaming) run.timed = true;
  else if (run.timed && run.endedAt === undefined) run.endedAt = Date.now();
}

function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s === 0) return "<1 s";
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
/** The thought's first two lines, markdown marks dropped. */
function headPreview(text: string): string {
  return text.slice(0, 600).trim().split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-+>*]\s+|#{1,6}\s*)/, "").replace(/[*_`~]/g, "").trim())
    .filter(Boolean).slice(0, 2).join(" ");
}

/** The thought's newest two lines, for a minimized card while it is written. */
function tailPreview(text: string): string {
  const lines = text.slice(-600).split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-+>*]\s+|#{1,6}\s*)/, "").replace(/[*_`~]/g, "").trim())
    .filter(Boolean);
  return lines.slice(-2).join(" ");
}

export function ReasoningPane({
  reasoning,
  botId,
  turnKey,
  index = 0,
  turnStreaming = false,
  runStreaming,
  minimized = false,
  tuckAway = false,
  marker = false,
  keepOpen = false,
  foldAtEnd = false,
}: {
  reasoning: string;
  botId?: string | null;
  /** The turn this thought belongs to, the same live and saved. */
  turnKey?: string;
  /** Which of the turn's thoughts this is. */
  index?: number;
  /** The whole turn is still being written. */
  turnStreaming?: boolean;
  /** This run is still receiving text: follow its newest line. */
  runStreaming: boolean;
  /** TASK-3118 Min: the thought being written stays a folded card whose
   *  preview follows its newest lines. */
  minimized?: boolean;
  /** TASK-3118 Auto/Min: once written and read, the thought goes away. */
  tuckAway?: boolean;
  /** TASK-3962 Auto: a tucked thought leaves one faint line that reopens it. */
  marker?: boolean;
  /** TASK-3150: the quick menu's lightbulb; finished thoughts stay expanded
   *  until tapped closed. */
  keepOpen?: boolean;
  /** TASK-4077: the reply's end cuts the reading time short. */
  foldAtEnd?: boolean;
}) {
  const [run] = React.useState(() => runFor(`${botId ?? ""}:${turnKey ?? ""}`, index, reasoning));
  const remembers = marker || minimized;
  const [manualPick, setManualOpen] = React.useState<boolean | null>(() => (remembers ? run.picked ?? null : null));
  const pick = (next: boolean) => {
    setManualOpen(next);
    if (remembers) rememberPick(run, next);
  };
  const manualOpen = manualPick ?? keepOpen;
  const [sheet, setSheet] = React.useState(false);
  const isTouch = useTouchDevice();
  const now = useNow(runStreaming);

  const [hovered, setHovered] = React.useState(false);
  // TASK-3125: a thought watched live stays open for a reading time after it
  // ends. Restored from run memory when the pane remounts mid-linger.
  // A run last seen being written that mounts finished ended during the
  // remount, so its reading time starts here.
  const [lingerUntil, setLingerUntil] = React.useState(() => (
    !runStreaming && run.timed && run.endedAt === undefined
      ? Date.now() + lingerMs(reasoning) : run.lingerUntil ?? 0
  ));
  const [wasStreaming, setWasStreaming] = React.useState(runStreaming);
  if (wasStreaming !== runStreaming) {
    setWasStreaming(runStreaming);
    setLingerUntil(runStreaming ? 0 : now + lingerMs(reasoning));
  }
  React.useEffect(() => {
    trackRun(run, reasoning, runStreaming);
  }, [run, reasoning, runStreaming]);
  const paneRef = React.useRef<HTMLDivElement>(null);
  const foldsOutOfView = marker && tuckAway;
  React.useEffect(() => {
    rememberLinger(run, lingerUntil);
    // Fold when the time is up, unless the pointer is resting on the thought.
    if (!lingerUntil || hovered) return;
    let stopWatching: (() => void) | undefined;
    const timer = setTimeout(() => {
      const el = paneRef.current;
      const transcript = foldsOutOfView && el ? transcriptOf(el) : null;
      if (el && transcript) stopWatching = whenAboveView(el, transcript, () => setLingerUntil(0));
      else setLingerUntil(0);
    }, Math.max(0, lingerUntil - Date.now()));
    return () => { clearTimeout(timer); stopWatching?.(); };
  }, [run, lingerUntil, hovered, foldsOutOfView]);
  const lingering = !runStreaming && lingerUntil > 0 && !(foldAtEnd && !turnStreaming);
  const open = minimized ? manualOpen : runStreaming || manualOpen || lingering;
  const toggle = () => {
    // On Min the card is folded even while it lingers, so a tap is a plain toggle.
    if (minimized) { setLingerUntil(0); pick(!manualOpen); return; }
    if (runStreaming) { return; }
    // Tapping a thought that is still lingering keeps it open. Past its reading
    // time it is only waiting to leave the view, so a tap closes it.
    if (lingering && !manualOpen) { setLingerUntil(0); pick(Date.now() < lingerUntil); return; }
    pick(!manualOpen);
  };
  const onPointerEnter = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && lingering) setHovered(true);
  };
  const onPointerLeave = () => {
    if (!hovered) return;
    // A short grace after the pointer leaves, so it doesn't fold under the cursor.
    if (lingerUntil) setLingerUntil(Math.max(lingerUntil, Date.now() + 1500));
    setHovered(false);
  };

  // Chat frame: the turn's state (Waiting, Compacting, Stalled) lives in the
  // composer chip (TASK-3109); this header only names the reasoning.
  const label = runStreaming ? "Thinking" : "Thought";
  const stats = runStreaming ? clockText(now - run.startedAt)
    : run.endedAt !== undefined ? clockText(run.endedAt - run.startedAt) : null;
  const preview = open ? "" : minimized && runStreaming ? tailPreview(reasoning) : headPreview(reasoning);

  // TASK-3118: Auto/Min tuck the thought away once it has been read; the
  // reply's lightbulb brings it back.
  // TASK-3166: the pane is a "tool:" scroll anchor so the follow pin holds an
  // automatic fold's room like a collapsing tool card. A tucked thought keeps
  // a zero-height anchor: a vanished anchor would not count as a collapse.
  // TASK-4956: one the reader has opened or closed stays, folded or open.
  const scrollAnchor = {
    "data-scroll-anchor": run.anchor,
    "data-tool-layout-policy": LATE_FOLD_POLICY,
    "data-tool-status": runStreaming ? "running" : "done",
  };
  const asMarker = marker && tuckAway && !runStreaming && !lingering;
  if (tuckAway && !asMarker && !runStreaming && !lingering && manualPick === null) {
    return <div {...scrollAnchor} data-thought-tucked data-tool-expanded="false" aria-hidden="true" />;
  }

  const body = (
    <ReasoningBody reasoning={reasoning} streaming={runStreaming} className={BODY_CLASS} />
  );

  const fullView = sheet && typeof document !== "undefined" && createPortal(
    <div role="dialog" aria-label="Reasoning" className="fixed inset-0 z-[80] flex flex-col bg-[#0b0f19]">
      <div className="flex min-h-12 items-center gap-2 border-b border-white/10 px-3 pt-[env(safe-area-inset-top)]">
        <Lightbulb className="h-4 w-4 text-amber-200/70" aria-hidden="true" />
        <span className="font-medium text-white/90">{label}</span>
        {stats && <span className="tabular-nums text-caption text-white/50">· {stats}</span>}
        <button type="button" onClick={() => setSheet(false)} aria-label="Close" className="touch-hit ml-auto flex h-9 w-9 items-center justify-center rounded-md text-white/80 hover:bg-white/[0.08]">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 pb-[max(1rem,env(safe-area-inset-bottom))]">{body}</div>
    </div>,
    document.body,
  );

  if (asMarker) {
    // One 16px line. The -4px margins sit inside the row, not on it, so the
    // row's own height is all a fold gives back to the follow pin.
    return (
      <div {...scrollAnchor} data-tool-expanded={open} data-reasoning-pane={open ? "open" : "closed"} className="relative flow-root w-full min-w-0">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          data-thought-row="marker"
          className={`relative -my-1 flex h-4 w-full touch-manipulation select-none items-center gap-[5px] whitespace-nowrap text-left text-caption font-[450] leading-4 tabular-nums transition-colors after:absolute after:inset-x-0 after:-inset-y-px hover:text-[#e4eaff] focus-visible:text-[#e4eaff] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#a5c8ff] active:text-[#e4eaff] motion-reduce:transition-none ${open ? "text-[#e4eaff]" : "text-[#a4b3cb]"}`}
        >
          <span aria-hidden="true" className="h-px w-3 shrink-0 bg-current opacity-[0.24]" />
          <span aria-hidden="true" className={`mr-[3px] h-1.5 w-1.5 shrink-0 border-r-[1.25px] border-t-[1.25px] border-current ${open ? "-translate-y-px rotate-[135deg]" : "rotate-45"}`} />
          {label}{stats && ` · ${stats}`}
          <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-current to-transparent opacity-[0.24]" />
        </button>
        {open && isTouch && (
          // Reaches down over the thought, never up over the card above.
          <button
            type="button"
            onClick={() => setSheet(true)}
            aria-label="Expand reasoning"
            className="absolute -top-1 right-0 z-10 flex h-9 items-start gap-1 px-2 text-caption leading-4 text-white/70 active:text-white"
          >
            <Maximize2 className="mt-0.5 h-3 w-3" aria-hidden="true" />Expand
          </button>
        )}
        {open && (
          <div aria-label="Reasoning" className="-mb-1 max-w-[82ch] pb-1.5 pl-[31px] pr-2.5 pt-[7px]">
            <ReasoningBody reasoning={reasoning} streaming={false} className={MARKER_BODY_CLASS} />
          </div>
        )}
        {fullView}
      </div>
    );
  }

  return (
    <div ref={paneRef} {...scrollAnchor} data-tool-expanded={open} data-reasoning-pane={runStreaming ? "live" : open ? "open" : "closed"} className="w-full min-w-0 rounded-lg" onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      <div className="flex w-full min-w-0 items-start gap-1 pl-2 pr-1">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          data-thought-row={runStreaming ? "live" : "settled"}
          className="flex min-h-8 min-w-0 flex-1 flex-col justify-center py-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20"
        >
          <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-label text-white/80">
            <Lightbulb className="h-[14px] w-[14px] shrink-0 text-amber-200/70" aria-hidden="true" />
            <span className="shrink-0 font-medium">{label}</span>
            {stats && <span className="shrink-0 tabular-nums text-white/50">· {stats}</span>}
            {!runStreaming && (
              <ChevronRight aria-hidden="true" className={`ml-auto h-3.5 w-3.5 shrink-0 text-white/50 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
            )}
          </span>
          {preview && <span data-thought-preview className="mt-0.5 line-clamp-2 pl-[22px] text-caption text-white/50">{preview}</span>}
        </button>
        {open && isTouch && reasoning.trim() && (
          <button
            type="button"
            onClick={() => setSheet(true)}
            aria-label="Expand reasoning"
            className="touch-hit flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-caption text-white/70 hover:bg-white/[0.08]"
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />Expand
          </button>
        )}
      </div>
      {open && (
        <div
          aria-label={runStreaming ? "Live reasoning" : "Reasoning"}
          className="px-2 pb-2 pl-[30px]"
        >
          {body}
        </div>
      )}
      {fullView}
    </div>
  );
}
