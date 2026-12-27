"use client";

/**
 * TaskModal — a centered dialog that renders a task's full content using the
 * shared TaskDetailView. Opened from the all-tasks grid (row click). Fetches
 * the complete task (steps / dependsOn) since list payloads omit them.
 */

import { useEffect, useId } from "react";
import { PopupShell } from "@/lib/ui/PopupShell";
import { Loader2, X } from "lucide-react";
import dynamic from "@/lib/lazyImport";
import { TaskLoadError, useTaskLoad } from "./TaskLoad";

function LoadingTask() {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-body text-white/40">
      <Loader2 className="h-4 w-4 animate-spin" /> Loading task…
    </div>
  );
}

const TaskDetailView = dynamic(() => import("./TaskDetailView"), { preload: true, loading: () => <LoadingTask /> });

export default function TaskModal({
  taskId,
  onClose,
  onLoaded,
}: {
  taskId: string;
  onClose: () => void;
  /** Reports the loaded task's ids, e.g. so the URL can show its TASK-N. */
  onLoaded?: (task: { id: string; shortId: string }) => void;
}) {
  const titleId = useId();

  const { load, task } = useTaskLoad(taskId);
  const { isLoading } = load;

  const loadedId = task?.id;
  const loadedShortId = task?.shortId;
  useEffect(() => {
    if (loadedId && loadedShortId) onLoaded?.({ id: loadedId, shortId: loadedShortId });
  }, [loadedId, loadedShortId, onLoaded]);

  // The route owner still clears ?task= on close/back. The shared shell owns
  // focus trapping, topmost Escape, scroll lock, portal and focus return.
  return (
    <PopupShell
      onClose={onClose}
      labelledBy={titleId}
      overlayClassName="bg-slate-950/75 backdrop-blur-sm"
      presentation="workspace"
      dataAttribute="task-detail"
    >
      <h2 id={titleId} className="sr-only">
        {task ? `${task.shortId}: ${task.title}` : isLoading ? "Loading task" : "Task"}
      </h2>
      {/* Keep scrollbar width stable while the task loads. The relative scroller
          also contains positioned labels in the task details (TASK-1285). */}
      <div className="relative min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] px-3 py-5 sm:px-8 sm:py-7">
        {/* In the content corner, not a separate full-width chrome row. The
            detail's metadata reserves pr-12; keep close available in all states. */}
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3 top-2 z-10 inline-flex h-11 w-11 items-center justify-center rounded-lg text-white/60 transition hover:bg-slate-800 hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 sm:right-8 sm:top-4"
          title="Close (Esc)"
          aria-label="Close task"
        >
          <X className="h-4 w-4" />
        </button>
        {isLoading ? (
          <LoadingTask />
        ) : (
          <>
            {/* Clear of the close button in the corner. */}
            <TaskLoadError load={load} className="mb-4 mr-12" />
            {/* Keyed: a cached card can follow another with no loading state, and text held in its editor must not follow. */}
            {task ? <TaskDetailView key={task.id} task={task} editable variant="modal" /> : null}
          </>
        )}
      </div>
    </PopupShell>
  );
}
