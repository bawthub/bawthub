"use client";

import React from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Lightbulb, Maximize2, X } from "lucide-react";
import { ReasoningBody } from "./ReasoningBody";
import { REASONING_BODY_BASE_CLASS } from "./reasoningBodyStyle";
import { useNow } from "../agentDock/FloatingAgentPill";
import { useTouchDevice } from "../viewport/useTouchDevice";
import { LATE_FOLD_POLICY } from "../viewport/contentFloor";

/**
 * TASK-3102 r5: each thought is its own row in the reply's step block, where
 * it happened.
 *  - While this thought is being written it is open and grows at body size.
 *  - When the bot moves on it folds in place to "Thought · 12 s" plus its
 *    first two lines; tapping opens or folds just this thought.
 *  - On touch, "Expand" opens a full-height sheet.
 */

const BODY_CLASS = `${REASONING_BODY_BASE_CLASS} text-body leading-[1.55] !text-white/90`;

// ---- per-run memory: the pane remounts when a run moves in the reply ----
// A run is matched by its opening text, which only grows while it streams.
type RunState = { head: string; startedAt: number; endedAt?: number; lingerUntil?: number };
const runsByBot = new Map<string, RunState[]>();
function runFor(botId: string | null | undefined, reasoning: string): RunState {
  const head = reasoning.slice(0, 40);
  const list = runsByBot.get(botId ?? "") ?? [];
  const known = list.find((r) => head.startsWith(r.head) || r.head.startsWith(head));
  if (known) {
    if (head.length > known.head.length) known.head = head;
    return known;
  }
  const fresh: RunState = { head, startedAt: Date.now() };
  runsByBot.set(botId ?? "", [fresh, ...list].slice(0, 20));
  return fresh;
}

/** TASK-3125: how long a finished thought stays open so it can be read:
 *  about 1 s per 15 words, at least 10 s, at most 15 s. */
export function lingerMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(15_000, Math.max(10_000, Math.round((words / 15) * 1000)));
}

function rememberLinger(run: RunState, until: number) { run.lingerUntil = until; }

function markRunEnded(run: RunState) {
  if (run.endedAt === undefined) run.endedAt = Date.now();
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
  runStreaming,
  minimized = false,
  tuckAway = false,
  keepOpen = false,
}: {
  reasoning: string;
  botId?: string | null;
  /** The whole turn is still being written (kept for callers; no effect). */
  turnStreaming?: boolean;
  /** This run is still receiving text: follow its newest line. */
  runStreaming: boolean;
  /** TASK-3118 Min: the thought being written stays a folded card whose
   *  preview follows its newest lines. */
  minimized?: boolean;
  /** TASK-3118 Auto/Min: once written and read, the thought goes away. */
  tuckAway?: boolean;
  /** TASK-3150: the quick menu's lightbulb; finished thoughts stay expanded
   *  until tapped closed. */
  keepOpen?: boolean;
}) {
  const [run] = React.useState(() => runFor(botId, reasoning));
  const [manualPick, setManualOpen] = React.useState<boolean | null>(null);
  const manualOpen = manualPick ?? keepOpen;
  const [sheet, setSheet] = React.useState(false);
  const isTouch = useTouchDevice();
  const now = useNow(runStreaming);

  const [hovered, setHovered] = React.useState(false);
  // TASK-3125: a thought watched live stays open for a reading time after it
  // ends. Restored from run memory when the pane remounts mid-linger.
  const [lingerUntil, setLingerUntil] = React.useState(() => run.lingerUntil ?? 0);
  const [wasStreaming, setWasStreaming] = React.useState(runStreaming);
  if (wasStreaming !== runStreaming) {
    setWasStreaming(runStreaming);
    setLingerUntil(runStreaming ? 0 : now + lingerMs(reasoning));
  }
  React.useEffect(() => {
    if (!runStreaming) markRunEnded(run);
  }, [run, runStreaming]);
  React.useEffect(() => {
    rememberLinger(run, lingerUntil);
    // Fold when the time is up, unless the pointer is resting on the thought.
    if (!lingerUntil || hovered) return;
    const timer = setTimeout(() => setLingerUntil(0), Math.max(0, lingerUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [run, lingerUntil, hovered]);
  const lingering = !runStreaming && lingerUntil > 0;
  const open = minimized ? manualOpen : runStreaming || manualOpen || lingering;
  const toggle = () => {
    if (runStreaming && !minimized) { return; }
    if (runStreaming) { setManualOpen(!manualOpen); return; }
    // Tapping a thought that is still lingering keeps it open.
    if (lingering && !manualOpen) { setLingerUntil(0); setManualOpen(true); return; }
    setManualOpen(!manualOpen);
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
  const scrollAnchor = {
    "data-scroll-anchor": `tool:thought:${botId ?? ""}:${run.startedAt}`,
    "data-tool-layout-policy": LATE_FOLD_POLICY,
    "data-tool-status": runStreaming ? "running" : "done",
  };
  if (tuckAway && !runStreaming && !lingering && !manualOpen) {
    return <div {...scrollAnchor} data-tool-expanded="false" aria-hidden="true" />;
  }

  const body = (
    <ReasoningBody reasoning={reasoning} streaming={runStreaming} className={BODY_CLASS} />
  );

  return (
    <div {...scrollAnchor} data-tool-expanded={open} data-reasoning-pane={runStreaming ? "live" : open ? "open" : "closed"} className="w-full min-w-0 rounded-lg" onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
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
      {sheet && typeof document !== "undefined" && createPortal(
        <div role="dialog" aria-label="Reasoning" className="fixed inset-0 z-[80] flex flex-col bg-[#0b0f19]">
          <div className="flex min-h-12 items-center gap-2 border-b border-white/10 px-3 pt-[env(safe-area-inset-top)]">
            <Lightbulb className="h-4 w-4 text-amber-200/70" aria-hidden="true" />
            <span className="font-medium text-white/90">{label}</span>
            <span className="tabular-nums text-caption text-white/50">· {stats}</span>
            <button type="button" onClick={() => setSheet(false)} aria-label="Close" className="touch-hit ml-auto flex h-9 w-9 items-center justify-center rounded-md text-white/80 hover:bg-white/[0.08]">
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 pb-[max(1rem,env(safe-area-inset-bottom))]">{body}</div>
        </div>,
        document.body,
      )}
    </div>
  );
}
