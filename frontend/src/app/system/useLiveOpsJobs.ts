"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { updateAnnouncedRestart } from "./announcedRestart";
import { onAppResync } from "../chat/stream/appResync";
import { applyOpsJobsLive, keepNewerLiveJobs, OPS_JOBS_LIVE_WINDOW_EVENT, parseOpsJobsLive, type LiveJobsData } from "./opsJobsLive";

// Stable while the query has no data: callers compare `jobs` by identity
// (SystemStatusBanners adjusts state during render when it changes), so a fresh
// `[]` per render loops until React throws #301.
const NO_JOBS: OpsJob[] = [];
const QUERY_KEY = ["ops-live-jobs"] as const;

/** One app-wide ledger read shared by the banner, chat and Operations strip. */
export function useLiveOpsJobs() {
  const queryClient = useQueryClient();
  const query = useQuery<LiveJobsData>({
    queryKey: QUERY_KEY,
    // A frame that landed while this read was in flight is newer: keep it.
    queryFn: async () => keepNewerLiveJobs(
      await api<LiveJobsData>("/ops/jobs/live"), queryClient.getQueryData<LiveJobsData>(QUERY_KEY)),
    // Streaming first (TASK-3183): loaded once, then every job or release move
    // arrives as an `ops_jobs_live` frame carrying the rows; only app:resync
    // (reconnect, wake, network return) reloads. No timer (TASK-1184).
    staleTime: Infinity,
  });
  useEffect(() => {
    const reload = () => { void queryClient.invalidateQueries({ queryKey: QUERY_KEY }); };
    const onLive = (event: Event) => {
      const parsed = parseOpsJobsLive((event as CustomEvent).detail);
      if (!parsed) return;
      const next = applyOpsJobsLive(queryClient.getQueryData<LiveJobsData>(QUERY_KEY), parsed);
      if (next === "reload") reload();
      else if (next) queryClient.setQueryData(QUERY_KEY, next);
    };
    window.addEventListener(OPS_JOBS_LIVE_WINDOW_EVENT, onLive);
    const offResync = onAppResync(reload, undefined, { spread: true });
    return () => {
      window.removeEventListener(OPS_JOBS_LIVE_WINDOW_EVENT, onLive);
      offResync();
    };
  }, [queryClient]);
  const jobs = query.data?.jobs ?? NO_JOBS;
  // TASK-3250: a running restart op is the server announcing its own restart.
  useEffect(() => { if (query.data) updateAnnouncedRestart(jobs); }, [query.data, jobs]);
  return { ...query, jobs };
}

/** Subscribe to the app-shell query without creating another poll per chat row. */
export function useCachedLiveOpsJobs(): OpsJob[] {
  const { data } = useQuery<LiveJobsData>({
    queryKey: QUERY_KEY,
    queryFn: () => api<LiveJobsData>("/ops/jobs/live"),
    enabled: false,
  });
  return data?.jobs ?? NO_JOBS;
}
