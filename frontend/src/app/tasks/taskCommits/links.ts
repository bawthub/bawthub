/** TASK-1599: pure helpers shared by the task popup and the scoped Repos view. */
import type { TaskChangedFilesSummary } from "@/lib/wire/tasks";

export function taskScopeHref(taskRef: string): string {
  return `/repos?${new URLSearchParams({ scope: "task", task: taskRef })}`;
}

/** Builds the summary `ChangedFilesRow` expects from loose turn files. */
export function uncommittedSummary(files: TaskChangedFilesSummary["files"]): (TaskChangedFilesSummary & { turn_ids: string[] }) | null {
  if (!files.length) return null;
  return {
    turn_id: files[files.length - 1].turn_id,
    turn_ids: [...new Set(files.map((file) => file.turn_id))],
    files,
    total_files: files.length,
    total_additions: files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
    total_deletions: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
  };
}
