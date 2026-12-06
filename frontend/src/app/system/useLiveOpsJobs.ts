"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { OPS_RELEASE_WINDOW_EVENT, useLiveRefresh } from "../notifications/liveRefresh";

// Stable while the query has no data: callers compare `jobs` by identity
// (SystemStatusBanners adjusts state during render when it changes), so a fresh
// `[]` per render loops until React throws #301.
const NO_JOBS: OpsJob[] = [];

/** One app-wide ledger read shared by the banner, chat and Operations strip. */
export function useLiveOpsJobs() {
  const queryClient = useQueryClient();
  const query = useQuery<{ jobs: OpsJob[] }>({
    queryKey: ["ops-live-jobs"],
    queryFn: () => api<{ jobs: OpsJob[] }>("/ops/jobs/live"),
    staleTime: 1000,
    // No timer (TASK-1184): job transitions arrive as `ops_job` system events,
    // jobs with no caller user as `state_changed` ops_jobs (TASK-2109), and
    // anything missed while disconnected or hidden is repaired by app:resync.
  });
  const refresh = () => { void queryClient.invalidateQueries({ queryKey: ["ops-live-jobs"] }); };
  useLiveRefresh(refresh, {
    systemKinds: ["ops_job", "approval"],
    windowEvents: [OPS_RELEASE_WINDOW_EVENT, "ops-jobs:refresh", "approvals:refresh"],
    stateTopics: ["ops_jobs", "ops_releases"],
  });
  return { ...query, jobs: query.data?.jobs ?? NO_JOBS };
}

/** Subscribe to the app-shell query without creating another poll per chat row. */
export function useCachedLiveOpsJobs(): OpsJob[] {
  const { data } = useQuery<{ jobs: OpsJob[] }>({
    queryKey: ["ops-live-jobs"],
    queryFn: () => api<{ jobs: OpsJob[] }>("/ops/jobs/live"),
    enabled: false,
  });
  return data?.jobs ?? NO_JOBS;
}
