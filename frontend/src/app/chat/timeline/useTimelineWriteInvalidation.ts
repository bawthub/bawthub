import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { APP_RESYNC_EVENT } from "../stream/appResync";
import { MESSAGES_REMOVED_WINDOW_EVENT } from "../history/messagesRemoved";
import type { TimelineIndex } from "./timelineApi";
import { localDateKey } from "./timelineDates";

type WriteDetail = { bot_id?: string; botId?: string; userId?: string; user_id?: string; session_id?: string | null; ts?: number };

/**
 * TASK-2767: a completed turn in a thread the cached index already shows for
 * today only moves that mark's counts, so turn end marks the index stale
 * without loading it (a healthy stream loads nothing at turn end). A turn that
 * opens a new day or thread mark needs the server's day/segment bucketing, so
 * it still refreshes.
 */
export function turnCompleteNeedsTimelineRefetch(indexes: readonly (TimelineIndex | undefined)[], detail: WriteDetail | undefined): boolean {
  const sessionId = detail?.session_id;
  if (!sessionId) return true;
  const ts = typeof detail?.ts === "number" ? detail.ts : Date.now() / 1000;
  const loaded = indexes.filter((index): index is TimelineIndex => !!index);
  if (loaded.length === 0) return false;
  return loaded.some((index) => {
    const today = localDateKey(ts, index.tz);
    const day = index.days.find((d) => d.date === today);
    return !day?.segments.some((segment) => segment.session_id === sessionId);
  });
}

function invalidateTimeline(client: QueryClient, userId: string, botId: string, refetch: boolean): void {
  const refetchType = refetch ? "active" : "none";
  void client.invalidateQueries({ queryKey: ["chat-timeline", userId, botId], refetchType });
  void client.invalidateQueries({ queryKey: ["chat-timeline-detail", userId, botId], refetchType });
}

/** Coalesce durable write/turn signals; transcript pagination is never a write. */
export function useTimelineWriteInvalidation(userId: string, botId: string): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!userId || !botId) return;
    let timer: number | undefined;
    const schedule = (event: Event) => {
      const detail = (event as CustomEvent<WriteDetail>).detail;
      if (detail?.bot_id && detail.bot_id !== botId || detail?.botId && detail.botId !== botId) return;
      if (detail?.userId && detail.userId !== userId || detail?.user_id && detail.user_id !== userId) return;
      // TASK-3832: removed messages only lower counts; the next open reads them.
      if (event.type === MESSAGES_REMOVED_WINDOW_EVENT) {
        invalidateTimeline(client, userId, botId, false);
        return;
      }
      if (event.type === "app:turn-complete") {
        const cached = client.getQueriesData<TimelineIndex>({ queryKey: ["chat-timeline", userId, botId] }).map(([, data]) => data);
        if (!turnCompleteNeedsTimelineRefetch(cached, detail)) {
          invalidateTimeline(client, userId, botId, false);
          return;
        }
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => invalidateTimeline(client, userId, botId, true), 750);
    };
    // A second client may change links without a task event on this browser's
    // bot SSE. app:resync (wake, reconnect; TASK-1184) revalidates once on
    // return; nothing polls while the tab stays open.
    const events = ["app:turn-complete", "app:session-reset", "app:timeline-write", "app:sse-long-gap", APP_RESYNC_EVENT, MESSAGES_REMOVED_WINDOW_EVENT];
    for (const name of events) window.addEventListener(name, schedule);
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, schedule);
    };
  }, [userId, botId, client]);
}
