"use client";

/**
 * Reading one whole task, for the popup and an expanded row: one query and one
 * way to say it failed (TASK-4335).
 */

import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { agentsApi, type AgentTask } from "@/app/tasks/api";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { RequestError } from "@/lib/requestError";
import LoadError from "../../tools/_components/LoadError";

/**
 * Whoever uses this shows `TaskLoadError`, so a failure raises no toast. A task
 * the server doesn't have is the answer null, not a failure: it replaces the
 * cached copy, so a later failed read can't bring that back.
 */
export const taskQuery = (id: string) => queryOptions<AgentTask | null>({
  queryKey: ["task", id],
  queryFn: () => agentsApi.getTask(id, failureShownByCaller()).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) return null;
    throw error;
  }),
  retry: 2,
});

/** The read, the task to show from it, and whether the last answer was that there isn't one. */
export function useTaskLoad(id: string, enabled = true) {
  const load = useQuery({ ...taskQuery(id), enabled });
  return { load, task: load.data ?? undefined, missing: load.data === null };
}

export function TaskLoadError({ load, className }: { load: UseQueryResult<AgentTask | null>; className?: string }) {
  if (load.data === null && !load.error) {
    // Deleting a task keeps its record, which still opens, so this is a wrong link or a record that was erased.
    return <p role="alert" className={`py-10 text-center text-body text-white/65 ${className ?? ""}`}>This task can’t be found. The link may be wrong, or the task was erased.</p>;
  }
  return <LoadError what="This task" kept="copy" load={load} className={className} />;
}
