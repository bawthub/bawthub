import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useChatStore } from "@/app/chat/useChatStore";
import { onAppEvent } from "@/lib/appEvents";
import { fetchSystemHealth, HEALTH_QUERY_KEY, healthFromEvent, newerHealth } from "@/lib/systemHealthApi";
import type { SystemHealthPayload } from "@/lib/systemHealth";
import { systemHealthAlerts, systemHealthView } from "@/lib/systemHealthView";

/** While the stream is down a verdict older than this reads as stale. */
const DISCONNECTED_STALE_MS = 90_000;

/** Window events already turned into an invalidation by some consumer. */
const handledEvents = new WeakSet<Event>();

/**
 * Health is pushed: the server publishes `health_changed` when its verdict
 * moves, and the app refetches the server's cached verdict then, on every
 * app:resync and on each stream error. A down stream retries with backoff and
 * every failed attempt is an `app:sse-error`, so an llm-bawt outage keeps
 * re-reading health without a timer (TASK-1184).
 */
export function useSystemHealth() {
  const queryClient = useQueryClient();
  const streamUp = useChatStore((s) => s.sseStatus === "connected");
  const query = useQuery({
    queryKey: HEALTH_QUERY_KEY,
    // A pushed verdict may land while this read is in flight: keep the newer.
    // Read the cache only after the fetch resolves, so a push during it counts.
    queryFn: async () => {
      const fetched = await fetchSystemHealth();
      return newerHealth(queryClient.getQueryData<SystemHealthPayload>(HEALTH_QUERY_KEY), fetched);
    },
    staleTime: Infinity,
    retry: false,
  });

  useEffect(() => {
    // Every mounted consumer hears the same Event object: only the first one
    // invalidates, so one change costs one request. A later, distinct event
    // still cancels and restarts an in-flight fetch, so its newer verdict wins.
    return onAppEvent(["app:health-changed", "app:resync", "app:sse-error"], (detail, event) => {
      if (handledEvents.has(event)) return;
      handledEvents.add(event);
      // TASK-3210: a health_changed frame carries the verdict; write it, no GET.
      const pushed = event.type === "app:health-changed" ? healthFromEvent(detail) : null;
      // Frames can arrive out of order; an older one never replaces a newer
      // verdict, and an in-flight read finishes (its queryFn keeps the newer).
      if (pushed) {
        queryClient.setQueryData<SystemHealthPayload>(HEALTH_QUERY_KEY, (current) => newerHealth(current, pushed));
        return;
      }
      void queryClient.invalidateQueries({ queryKey: HEALTH_QUERY_KEY, exact: true });
    });
  }, [queryClient]);

  const view = systemHealthView(query.data, query.isError, undefined, streamUp ? null : DISCONNECTED_STALE_MS);
  return { ...query, view, alerts: systemHealthAlerts(view) };
}
