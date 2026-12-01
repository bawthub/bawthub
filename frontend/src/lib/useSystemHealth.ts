import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useChatStore } from "@/app/chat/useChatStore";
import { APP_RESYNC_EVENT } from "@/app/chat/stream/appResync";
import { fetchSystemHealth, HEALTH_CHANGED_WINDOW_EVENT, HEALTH_QUERY_KEY } from "./systemHealthApi";
import { systemHealthAlerts, systemHealthView } from "./systemHealthView";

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
    queryFn: () => fetchSystemHealth(),
    staleTime: Infinity,
    retry: false,
  });

  useEffect(() => {
    // Every mounted consumer hears the same Event object: only the first one
    // invalidates, so one change costs one request. A later, distinct event
    // still cancels and restarts an in-flight fetch, so its newer verdict wins.
    const refresh = (event: Event) => {
      if (handledEvents.has(event)) return;
      handledEvents.add(event);
      void queryClient.invalidateQueries({ queryKey: HEALTH_QUERY_KEY, exact: true });
    };
    const events = [HEALTH_CHANGED_WINDOW_EVENT, APP_RESYNC_EVENT, "app:sse-error"];
    for (const name of events) window.addEventListener(name, refresh);
    return () => { for (const name of events) window.removeEventListener(name, refresh); };
  }, [queryClient]);

  const view = systemHealthView(query.data, query.isError, undefined, streamUp ? null : DISCONNECTED_STALE_MS);
  return { ...query, view, alerts: systemHealthAlerts(view) };
}
