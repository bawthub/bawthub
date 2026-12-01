/**
 * TaskTag — the site-standard identity tag for a task's short ID (`TASK-N`).
 *
 * Identity, not state: the tag always looks the same whatever the task's
 * status, so a task is recognisable at a glance in any list. Status is shown
 * separately with `TaskStatusBadge`, which carries its label as text (never
 * colour alone). Not a bot taxonomy tag (those are `BotChip`/tag pills).
 *
 * Usage: put the TaskTag first, before the title, and don't repeat the ID or
 * status in the row's snippet. See bawthub skill design-system § TaskTag.
 */

import type { ReactNode } from "react";
import type { TaskStatus } from "@/lib/taskStatuses";
import { STATUS_META, taskStatusLabel } from "./taskStatus";

type TagSize = "xs" | "sm";

const TAG_SIZE: Record<TagSize, string> = {
  xs: "h-5 px-1.5 text-caption",
  sm: "h-6 px-2 text-caption",
};

export interface TaskTagProps {
  shortId: string;
  size?: TagSize;
  /** Optional rendered ID (e.g. with a search highlight). Defaults to `shortId`. */
  children?: ReactNode;
  className?: string;
}

export function TaskTag({ shortId, size = "xs", children, className = "" }: TaskTagProps) {
  return (
    <span
      data-task-tag=""
      title={shortId}
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-md border border-sky-300/30 bg-sky-400/[0.12] font-mono font-semibold leading-none tracking-tight tabular-nums text-sky-100 ${TAG_SIZE[size]} ${className}`}
    >
      {children ?? shortId}
    </span>
  );
}

export interface TaskStatusBadgeProps {
  status: TaskStatus;
  /** Show the status icon before the label. */
  icon?: boolean;
  className?: string;
}

/**
 * Status palettes whose `STATUS_META` text is intentionally dim (row-level
 * de-emphasis elsewhere) but too faint for an 11px label. The badge keeps their
 * background/border and swaps only the foreground to one that clears 4.5:1.
 */
const LEGIBLE_TEXT: Partial<Record<TaskStatus, string>> = {
  QUEUED: "text-white/60",
  CANCELLED: "text-white/60",
  DELETED: "text-red-300",
};

const FALLBACK_BADGE = "border-white/10 bg-white/5 text-white/60";

/** Badge classes for a status, with its label text guaranteed legible. */
export function taskStatusBadgeClass(status: TaskStatus): string {
  const badge = STATUS_META[status]?.badge ?? FALLBACK_BADGE;
  const text = LEGIBLE_TEXT[status];
  if (!text) return badge;
  return [...badge.split(/\s+/).filter((c) => c && !c.startsWith("text-")), text].join(" ");
}

/** The task's status as a labelled pill, kept visually apart from its TaskTag. */
export function TaskStatusBadge({ status, icon = true, className = "" }: TaskStatusBadgeProps) {
  const Icon = STATUS_META[status]?.icon;
  return (
    <span
      className={`inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-caption font-medium leading-none ${taskStatusBadgeClass(status)} ${className}`}
    >
      {icon && Icon && <Icon className="h-3 w-3" aria-hidden />}
      {taskStatusLabel(status)}
    </span>
  );
}
