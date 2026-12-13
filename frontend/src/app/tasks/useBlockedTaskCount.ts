"use client";

// TASK-1368: how many tasks are BLOCKED on the user, across every row (the list
// endpoint's `total` is a COUNT over the filter, not one page). Drives the
// Tasks nav badge. No polling: it refreshes on mount, on window focus, when a
// status changes in this tab (invalidateBlockedTaskCount), and on every
// task_changed event from any tab or bot (TASK-1396, useTaskChangedEvents).

import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { agentsApi } from "./api";

export const BLOCKED_TASK_COUNT_QUERY_KEY = ["tasks-blocked-count"] as const;

/** A BLOCKED total with its database read stamp (epoch ms). */
export interface StampedCount { count: number; at: number }

/**
 * TASK-3180: newer stamp wins, whichever path delivered it (this hook's HTTP
 * read or a task_changed event). Both come from one server read under one
 * advisory lock, so stamps order them; a fetch that resolves late never
 * replaces a newer streamed count, and a late event never replaces a newer read.
 */
export function newerBlockedCount(prev: StampedCount | undefined, next: StampedCount): StampedCount {
  return prev && prev.at >= next.at ? prev : next;
}

export function useBlockedTaskCount(enabled = true): number {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: BLOCKED_TASK_COUNT_QUERY_KEY,
    queryFn: async ({ signal }) => {
      const read = await agentsApi.blockedCount({ signal });
      // Compare against the cache as it is now, after the await: a streamed
      // count may have landed while this read was in flight.
      return newerBlockedCount(queryClient.getQueryData<StampedCount>(BLOCKED_TASK_COUNT_QUERY_KEY), read);
    },
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  return data?.count ?? 0;
}

/** Call after any write that may have changed a task's status. */
export function invalidateBlockedTaskCount(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: BLOCKED_TASK_COUNT_QUERY_KEY });
}
