"use client";

import type { TaskStatus } from "@/app/tasks/api";
import { STATUS_META } from "@/app/tasks/taskStatus";

export default function TaskStatusIcon({
  status,
  size = 16,
}: {
  status: TaskStatus;
  size?: number;
}) {
  const config = STATUS_META[status] ?? STATUS_META.QUEUED;
  const Icon = config.icon;
  return (
    <Icon
      size={size}
      className={`${config.color} ${config.spin ? "animate-spin" : ""} shrink-0`}
      aria-label={config.label}
    />
  );
}

// Re-exported so existing `import { taskStatusLabel } from "./TaskStatusIcon"`
// call sites keep working; the single source of truth lives in taskStatus.ts.
export { taskStatusLabel } from "@/app/tasks/taskStatus";
