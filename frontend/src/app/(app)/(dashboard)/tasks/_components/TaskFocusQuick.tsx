"use client";

/**
 * TASK-1401: one-click focus for a task row outside the popup (the board's
 * Backlog rows, Spotlight's task results). An open, unfocused task gets a
 * "Focus" button that adds it to the bottom of the focus order in one click;
 * a focused task shows "#rank", which opens the focus list (TaskFocusList) to
 * move it or take it out. Finished tasks show nothing. Same rules as the
 * popup's chip (focusChipState) and the same write (useTaskMutation), so the
 * board, popup and lists all update together.
 *
 * Its own pointer, key and click events stay off the row, so pressing it
 * neither opens the task nor starts a drag.
 */

import { useRef, useState, type SyntheticEvent } from "react";
import { Loader2, Target } from "lucide-react";
import type { FocusOp } from "@/lib/taskFocus";
import { useTaskMutation } from "@/app/tasks/taskEdits";
import TaskFocusList from "./TaskFocusList";
import { focusChipState } from "./taskFocusChip";

export interface QuickFocusTask {
  id: string;
  shortId: string;
  status: string;
  focusRank?: number | null;
}

const BASE =
  "touch-hit inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 text-caption font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70 disabled:opacity-60";

const stop = (e: SyntheticEvent) => e.stopPropagation();

/** What a quick focus press sends: an unfocused task joins the bottom of the order. */
export const QUICK_FOCUS_OP: FocusOp = { on: true, placement: "bottom" };

export default function TaskFocusQuick({ task, className = "", listZClassName }: {
  task: QuickFocusTask;
  className?: string;
  /** Stacking layer for the focus list this opens (see TaskFocusList). */
  listZClassName?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const move = useTaskMutation((_edit, message) => setError(message));
  // After a press here, the rank the server gave: search results are a
  // snapshot, not the board's live grid, so they would otherwise go stale.
  const rank = move.isSuccess ? (move.data.focusRank ?? null) : task.focusRank;
  const state = focusChipState(task.status, rank, true);
  if (state.kind === "none") return null;

  const send = (focus: FocusOp) => {
    setError(null);
    move.mutate({ id: task.id, shortId: task.shortId, focus });
  };
  const guard = { onPointerDown: stop, onMouseDown: stop, onTouchStart: stop, onKeyDown: stop };

  if (state.kind === "focus") {
    return (
      <span className={`inline-flex items-center gap-1 ${className}`} {...guard} onClick={stop}>
        <button
          type="button"
          aria-label={`Focus ${task.shortId}`}
          title="Add to the bottom of the focus order"
          disabled={move.isPending}
          onClick={(e) => { e.stopPropagation(); send(QUICK_FOCUS_OP); }}
          className={`${BASE} border-dashed border-white/20 text-white/65 hover:border-cyan-300/50 hover:bg-cyan-400/10 hover:text-cyan-100`}
        >
          {move.isPending ? <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden /> : <Target className="h-3 w-3" aria-hidden />}
          Focus
        </button>
        {error && <span role="alert" className="text-caption text-rose-300" title={error}>Failed</span>}
      </span>
    );
  }

  return (
    <span className={`inline-flex items-center gap-1 ${className}`} {...guard} onClick={stop}>
      <button
        ref={anchorRef}
        type="button"
        aria-label={`${task.shortId} is focus #${state.rank}; move it`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="See the focus order and move this task"
        onClick={(e) => { e.stopPropagation(); setError(null); setOpen((o) => !o); }}
        className={`${BASE} border-cyan-300/30 bg-cyan-400/10 text-cyan-100 hover:brightness-125`}
      >
        <Target className="h-3 w-3" aria-hidden />
        #{state.rank}
      </button>
      <TaskFocusList open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} task={task}
        busy={move.isPending} error={error} onMove={send} zClassName={listZClassName} />
      {!open && error && <span role="alert" className="text-caption text-rose-300" title={error}>Failed</span>}
    </span>
  );
}
