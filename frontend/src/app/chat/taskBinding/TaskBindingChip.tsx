/**
 * TASK-705: visible marker that the current chat is bound to a task.
 *
 * Renders nothing unless its pane owns a valid `?task=TASK-N`. Shows the
 * task's shortId + a brief title, plus an X that clears the binding by
 * removing the URL param. Keep the surface tiny — this is a passive indicator,
 * not a chat control.
 */
import { useEffect, useState } from "react";
import { Link as LinkIcon, X } from "lucide-react";
import type { TaskBinding } from "./useTaskBindingParam";
import { agentsApi, type AgentTask } from "@/app/tasks/api";

/**
 * Local cache — task titles rarely change and the chip is mounted per chat.
 * A tiny module-scoped Map avoids introducing another TanStack Query wrapper
 * just to hydrate one string.
 */
const titleCache = new Map<string, string>();

export function cachedTaskTitle(taskRef: string): string | null {
  return titleCache.get(taskRef) ?? null;
}

export async function loadTitle(taskRef: string): Promise<string | null> {
  if (titleCache.has(taskRef)) return titleCache.get(taskRef) ?? null;
  try {
    const task: AgentTask = await agentsApi.getTask(taskRef);
    const title = task.title || task.shortId;
    titleCache.set(taskRef, title);
    return title;
  } catch {
    return null;
  }
}

export function TaskBindingChip({ binding }: { binding: TaskBinding }) {
  const { taskRef, clear } = binding;
  const [loaded, setLoaded] = useState<{ taskRef: string; title: string | null } | null>(null);

  useEffect(() => {
    if (!taskRef) return;
    let cancelled = false;
    void loadTitle(taskRef).then((next) => {
      if (!cancelled) setLoaded({ taskRef, title: next });
    });
    return () => {
      cancelled = true;
    };
  }, [taskRef]);

  if (!taskRef) return null;

  const shownTitle = (loaded?.taskRef === taskRef ? loaded.title : titleCache.get(taskRef)) ?? "…";

  return (
    <div
      aria-label={`Chat bound to ${taskRef}`}
      className="mx-3 mb-1.5 flex items-center gap-2 rounded-xl border border-cyan-300/30 bg-cyan-500/[0.08] px-3 py-1.5 text-caption text-cyan-100 shadow-sm"
    >
      <LinkIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="font-mono text-caption font-semibold uppercase tracking-wider text-cyan-200">
          {taskRef}
        </span>
        <span className="truncate text-cyan-100/85" title={shownTitle}>
          {shownTitle}
        </span>
      </span>
      <button
        type="button"
        onClick={clear}
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-cyan-200/70 transition hover:bg-cyan-400/20 hover:text-cyan-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
        aria-label="Clear task binding"
        title="Clear task binding"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export default TaskBindingChip;
