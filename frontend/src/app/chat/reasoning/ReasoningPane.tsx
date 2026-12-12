"use client";

import React from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Lightbulb, Maximize2, X } from "lucide-react";
import { ReasoningBody } from "./ReasoningBody";
import { REASONING_BODY_BASE_CLASS } from "./reasoningBodyStyle";
import { useNow } from "../agentDock/FloatingAgentPill";
import { useTouchDevice } from "../viewport/useTouchDevice";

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
type RunState = { head: string; startedAt: number; endedAt?: number };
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

function markRunEnded(run: RunState) {
  if (run.endedAt === undefined) run.endedAt = Date.now();
}

function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
/** The thought's first two lines, markdown marks dropped. */
function headPreview(text: string): string {
  return text.slice(0, 600).trim().split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-+>*]\s+|#{1,6}\s*)/, "").replace(/[*_`~]/g, "").trim())
    .filter(Boolean).slice(0, 2).join(" ");
}

export function ReasoningPane({
  reasoning,
  botId,
  runStreaming,
}: {
  reasoning: string;
  botId?: string | null;
  /** The whole turn is still being written (kept for callers; no effect). */
  turnStreaming?: boolean;
  /** This run is still receiving text: follow its newest line. */
  runStreaming: boolean;
}) {
  const [run] = React.useState(() => runFor(botId, reasoning));
  const [manualOpen, setManualOpen] = React.useState(false);
  const [sheet, setSheet] = React.useState(false);
  const isTouch = useTouchDevice();
  const now = useNow(runStreaming);

  React.useEffect(() => {
    if (!runStreaming) markRunEnded(run);
  }, [run, runStreaming]);
  const open = runStreaming || manualOpen;
  const toggle = () => { if (!runStreaming) setManualOpen((o) => !o); };

  // Chat frame: the turn's state (Waiting, Compacting, Stalled) lives in the
  // composer chip (TASK-3109); this header only names the reasoning.
  const label = runStreaming ? "Thinking" : "Thought";
  const stats = runStreaming ? clockText(now - run.startedAt)
    : run.endedAt !== undefined ? clockText(run.endedAt - run.startedAt) : null;
  const preview = open ? "" : headPreview(reasoning);

  const body = (
    <ReasoningBody reasoning={reasoning} streaming={runStreaming} className={BODY_CLASS} />
  );

  return (
    <div data-reasoning-pane={runStreaming ? "live" : open ? "open" : "closed"} className="w-full min-w-0 rounded-lg">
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
