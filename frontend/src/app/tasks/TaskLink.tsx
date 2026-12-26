/**
 * TaskLink — the one way to link to a task anywhere in the app.
 *
 * A plain click opens the shared task popup over the current page (no
 * navigation). The real `/tasks/tasks/<ref>` href stays, so middle-click,
 * modifier-click, copy link and open-in-new-tab still work.
 *
 * Children default to the task's `TaskTag`. Never hand-build a
 * `/tasks/tasks/…` link or `router.push` to one; use this.
 */

import type { MouseEvent, ReactNode } from "react";
import { isOrdinaryTaskLinkActivation } from "@/lib/taskLink";
import { TaskTag } from "./TaskTag";
import { useTaskModalStore } from "@/lib/useTaskModalStore";

/** The task page path for a TASK-N or cuid; for copied links only. */
export function taskPath(ref: string): string {
  return `/tasks/tasks/${encodeURIComponent(ref)}`;
}

export interface TaskLinkProps {
  /** TASK-N short id or task cuid. */
  taskRef: string;
  children?: ReactNode;
  className?: string;
  title?: string;
  "aria-label"?: string;
  /** Stop the click reaching a clickable parent row. Default true. */
  stopPropagation?: boolean;
}

export function TaskLink({ taskRef, children, className = "", title, stopPropagation = true, ...rest }: TaskLinkProps) {
  return (
    <a
      href={taskPath(taskRef)}
      title={title ?? `Open ${taskRef}`}
      aria-label={rest["aria-label"]}
      data-task-link=""
      className={className}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (stopPropagation) event.stopPropagation();
        if (!isOrdinaryTaskLinkActivation(event)) return;
        event.preventDefault();
        useTaskModalStore.getState().openTask(taskRef);
      }}
    >
      {children ?? <TaskTag shortId={taskRef} />}
    </a>
  );
}
