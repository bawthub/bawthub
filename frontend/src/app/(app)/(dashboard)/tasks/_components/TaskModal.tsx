"use client";

/**
 * TaskModal — a centered dialog that renders a task's full content using the
 * shared TaskDetailView. Opened from the all-tasks grid (row click). Fetches
 * the complete task (steps / dependsOn) since list payloads omit them.
 */

import { useEffect, useId, useRef } from "react";
import TaskQuickNav from "./TaskQuickNav";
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
  const body = useRef<HTMLDivElement>(null);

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
      <div className="flex h-11 shrink-0 items-stretch border-b border-sky-300/20 bg-[#1c3049] sm:pl-4 [@media(min-width:640px)_and_(pointer:fine)]:h-[34px]">
        {task && <TaskQuickNav key={task.id} task={task} body={body} />}
        <button
          type="button"
          onClick={onClose}
          className="ml-auto inline-flex w-11 shrink-0 items-center justify-center text-white/70 hover:bg-white/10 focus-visible:outline-sky-300"
          title="Close (Esc)"
          aria-label="Close task"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div ref={body} className="relative min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] px-3 py-4 sm:px-8">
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
