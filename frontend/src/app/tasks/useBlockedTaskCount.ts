"use client";

// TASK-1368: how many tasks are BLOCKED on the user, across every row (the list
// endpoint's `total` is a COUNT over the filter, not one page). Drives the
// Tasks nav badge. No polling: it refreshes on mount, on window focus, when a
// status changes in this tab (invalidateBlockedTaskCount), and on every
// task_changed event from any tab or bot (TASK-1396, useTaskChangedEvents).

import { useQuery, type QueryClient } from "@tanstack/react-query";
import { agentsApi } from "./api";

export const BLOCKED_TASK_COUNT_QUERY_KEY = ["tasks-blocked-count"] as const;

export function useBlockedTaskCount(enabled = true): number {
  const { data } = useQuery({
    queryKey: BLOCKED_TASK_COUNT_QUERY_KEY,
    queryFn: async ({ signal }) => (await agentsApi.listTasks({ status: "BLOCKED", limit: 1 }, { signal })).total,
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  return data ?? 0;
}

/** Call after any write that may have changed a task's status. */
export function invalidateBlockedTaskCount(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: BLOCKED_TASK_COUNT_QUERY_KEY });
}
