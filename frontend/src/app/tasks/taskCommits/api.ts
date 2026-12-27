/**
 * TASK-1599: client for a task's own commits (`/api/repos/task-commits`).
 */
import { readJson } from "@/lib/apiClient";
import { useQuery } from "@tanstack/react-query";
import type { TaskCommitsResponse } from "@/lib/wire/tasks";
import type { FileDiffContent } from "@/app/diffs/types";

const TASK_REF = /^TASK-\d+$/;

/** Same rule as the server: exactly `TASK-<digits>`, else null. */
export function parseTaskRef(raw: string | null | undefined): string | null {
  const value = raw?.trim() ?? "";
  return TASK_REF.test(value) ? value : null;
}

export async function fetchTaskCommits(taskRef: string, foreign: readonly string[] = [], signal?: AbortSignal) {
  const params = new URLSearchParams({ task: taskRef });
  for (const item of foreign) params.append("foreign", item);
  return readJson<TaskCommitsResponse>(await fetch(`/api/repos/task-commits?${params}`, { cache: "no-store", signal }));
}

export function taskCommitDiffQueryKey(taskRef: string, repoId: string, path: string, commit: string | null) {
  return ["task-commit-diff", taskRef, repoId, path, commit ?? "net"] as const;
}

export async function fetchTaskCommitDiff(
  taskRef: string,
  repoId: string,
  path: string,
  commit: string | null,
  signal?: AbortSignal,
): Promise<FileDiffContent> {
  const params = new URLSearchParams({ task: taskRef, repo: repoId, file: path });
  if (commit) params.set("commit", commit);
  return readJson<FileDiffContent>(await fetch(`/api/repos/task-commits/diff?${params}`, { cache: "no-store", signal }));
}

export function useTaskCommits(taskRef: string | null) {
  return useQuery({
    queryKey: ["task-commits", taskRef],
    queryFn: ({ signal }) => fetchTaskCommits(taskRef!, [], signal),
    enabled: Boolean(taskRef),
    staleTime: 30_000,
  });
}

/** Subjects of commits outside the task, for the "also edited" rows. */
export function useForeignCommits(taskRef: string | null, foreign: readonly string[]) {
  return useQuery({
    queryKey: ["task-commits-foreign", taskRef, [...foreign].sort()],
    queryFn: async ({ signal }) => (await fetchTaskCommits(taskRef!, foreign, signal)).foreign,
    enabled: Boolean(taskRef) && foreign.length > 0,
    staleTime: 5 * 60_000,
  });
}
