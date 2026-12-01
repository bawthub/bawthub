"use client";

/**
 * TASK-1380 / TASK-1529: the task popup's focus control, next to the status
 * badge. "Focus #rank" (or "Focus" on an open unfocused task) opens the focus
 * list in context (TaskFocusList): the whole order with this task in place,
 * to move it between real neighbours, to the top or bottom, or out. Finished
 * tasks show nothing (finishing clears focus). Read-only views show the rank.
 *
 * Writes go through useMoveTask, the board's own move: the board, the open
 * popup and the lists update at once, roll back if the server refuses, and
 * refetch after.
 */

import { useRef, useState } from "react";
import { ChevronDown, Target } from "lucide-react";
import type { AgentTask } from "@/app/tasks/api";
import type { FocusOp } from "@/lib/taskFocus";
import { useMoveTask } from "../board/useMoveTask";
import TaskFocusList from "./TaskFocusList";
import { CHIP, focusChipState } from "./taskFocusChip";

const FOCUSED = "border-cyan-300/30 bg-cyan-400/10 text-cyan-100";
const RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70";

export default function TaskFocusChip({ task, editable }: { task: AgentTask; editable: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const move = useMoveTask((_move, message) => setError(message));
  const state = focusChipState(task.status, task.focusRank, editable);
  if (state.kind === "none") return null;

  if (state.kind === "rank" && !state.menu) {
    return (
      <span className={`${CHIP} ${FOCUSED}`} title={`In focus, place ${state.rank}`}>
        <Target className="h-3 w-3" aria-hidden />
        Focus #{state.rank}
      </span>
    );
  }

  const send = (focus: FocusOp) => {
    setError(null);
    move.mutate({ id: task.id, shortId: task.shortId, focus });
  };
  const unfocused = state.kind === "focus";
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => { setError(null); setOpen((o) => !o); }}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={unfocused ? "Add to the focus order" : "See the focus order and move this task"}
        className={unfocused
          ? `${CHIP} border-dashed border-white/20 text-white/60 transition hover:border-cyan-300/40 hover:text-cyan-100 ${RING}`
          : `${CHIP} ${FOCUSED} transition hover:brightness-125 ${RING}`}
      >
        <Target className="h-3 w-3" aria-hidden />
        {unfocused ? "Focus" : `Focus #${state.rank}`}
        <ChevronDown className={`h-2.5 w-2.5 opacity-60 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      <TaskFocusList open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} task={task}
        busy={move.isPending} error={error} onMove={send} />
      {!open && error && <span role="alert" className="text-rose-300">Couldn’t change focus: {error}</span>}
    </>
  );
}
