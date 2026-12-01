"use client";

/**
 * TASK-1380: the task popup's archive control, in the focus chip's place. A
 * finished task gets "Archive", which takes it off the board's Done lane; an
 * archived one gets "Unarchive". Read-only views label an archived task.
 * Archiving is shared: it hides the task from Done for everyone, and the
 * server records who did it.
 *
 * Writes go through useMoveTask, like the board's archive button: the board
 * and the open popup update at once, roll back if the server refuses, and
 * refetch after.
 */

import { useState } from "react";
import { Archive, ArchiveRestore } from "lucide-react";
import type { AgentTask } from "@/app/tasks/api";
import { useMoveTask } from "../board/useMoveTask";
import { CHIP } from "./taskFocusChip";
import { archiveChipState } from "./taskArchiveChip";

export default function TaskArchiveChip({ task, editable }: { task: AgentTask; editable: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const move = useMoveTask((_move, message) => setError(message));
  const state = archiveChipState(task.status, task.archivedAt, editable);
  if (state.kind === "none") return null;

  if (state.kind === "archived") {
    return (
      <span className={`${CHIP} border-white/15 text-white/60`} title="Archived: hidden from the board's Done lane">
        <Archive className="h-3 w-3" aria-hidden />
        Archived
      </span>
    );
  }

  const Icon = state.to ? Archive : ArchiveRestore;
  const label = state.to ? "Archive" : "Unarchive";
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          move.mutate({ id: task.id, shortId: task.shortId, archived: state.to });
        }}
        disabled={move.isPending}
        aria-label={`${label} ${task.shortId}`}
        title={state.to ? "Hide from the board's Done lane, for everyone" : "Show on the board's Done lane again"}
        className={`${CHIP} ${state.to ? "border-dashed border-white/20 text-white/60" : "border-white/15 bg-white/5 text-white/75"} transition hover:border-white/40 hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:cursor-not-allowed disabled:opacity-50`}
      >
        <Icon className="h-3 w-3" aria-hidden />
        {label}
      </button>
      {error && <span role="alert" className="text-rose-300">Couldn’t {label.toLowerCase()}: {error}</span>}
    </>
  );
}
