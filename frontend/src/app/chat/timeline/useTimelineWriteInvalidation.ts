import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { APP_RESYNC_EVENT } from "../stream/appResync";

/** Coalesce durable write/turn signals; transcript pagination is never a write. */
export function useTimelineWriteInvalidation(userId: string, botId: string): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!userId || !botId) return;
    let timer: number | undefined;
    const schedule = (event: Event) => {
      const detail = (event as CustomEvent<{ bot_id?: string; botId?: string; userId?: string; user_id?: string }>).detail;
      if (detail?.bot_id && detail.bot_id !== botId || detail?.botId && detail.botId !== botId) return;
      if (detail?.userId && detail.userId !== userId || detail?.user_id && detail.user_id !== userId) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void client.invalidateQueries({ queryKey: ["chat-timeline", userId, botId] });
        void client.invalidateQueries({ queryKey: ["chat-timeline-detail", userId, botId] });
      }, 750);
    };
    // A second client may change links without a task event on this browser's
    // bot SSE. app:resync (wake, reconnect; TASK-1184) revalidates once on
    // return; nothing polls while the tab stays open.
    const events = ["app:turn-complete", "app:session-reset", "app:timeline-write", "app:sse-long-gap", APP_RESYNC_EVENT];
    for (const name of events) window.addEventListener(name, schedule);
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, schedule);
    };
  }, [userId, botId, client]);
}
