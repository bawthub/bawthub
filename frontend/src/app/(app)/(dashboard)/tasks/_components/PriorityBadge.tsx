"use client";

import type { TaskPriority } from "@/app/tasks/api";
import { PRIORITY_META } from "@/app/tasks/taskPriority";

export default function PriorityBadge({ priority }: { priority: TaskPriority }) {
  if (priority === "NONE") return null;
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-caption font-medium tracking-wide ${PRIORITY_META[priority].badge}`}
    >
      {PRIORITY_META[priority].shortLabel}
    </span>
  );
}
