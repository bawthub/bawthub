"use client";
import { onAppResync } from "@/app/chat/stream/appResync";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { watchPersistedToasts } from "./notificationFeed";
import {
  MAX_CATCH_UP_PAGES,
  SYSTEM_EVENT_WINDOW_EVENT,
  SystemEventsUnsupported,
  fetchSystemEvents,
  parseSystemEvent,
} from "./systemEvents";
import { useNotificationStore } from "./useNotificationStore";
import type { SystemEventReceipt } from "./systemEvents";

/**
 * Read `after=cursor` pages up to MAX_CATCH_UP_PAGES. No cursor reads the
 * newest page, whose has_more means older rows, so it stops there. A gap wider
 * than the page cap jumps to the newest page: the log keeps only the newest
 * MAX_NOTIFICATION_HISTORY rows anyway. `cursor()` returns undefined to stop.
 */
export async function catchUpSystemEvents(
  read: (after: string | null) => Promise<{ events: SystemEventReceipt[]; has_more: boolean }>,
  cursor: () => string | null | undefined,
  ingest: (events: SystemEventReceipt[], cursor: string | null) => void,
): Promise<void> {
  for (let page = 0; page <= MAX_CATCH_UP_PAGES; page++) {
    const current = cursor();
    if (current === undefined) return;
    const after = page < MAX_CATCH_UP_PAGES ? current : null;
    const result = await read(after);
    if (cursor() === undefined) return;
    const last = result.events.at(-1)?.id ?? null;
    ingest(result.events, last);
    if (!after || !result.has_more || !last) return;
  }
}

/**
 * TASK-1745: keep the Events log on the durable system ledger.
 *
 * Hydrates on mount and on user switch, catches up after every SSE (re)connect
 * by reading `after=cursor` pages, and appends live `system_event` receipts.
 * 404/503 marks the ledger unsupported, so TASK-1743's poll history stays.
 */
export function useSystemEventHistory(userId: string | null | undefined): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    const store = useNotificationStore.getState;
    if (!userId) {
      store().resetSystemScope(null);
      store().setSystemHistoryStatus("idle");
      return;
    }
    store().resetSystemScope(userId);
    const controller = new AbortController();
    let running: Promise<void> | null = null;
    let again = false;

    const catchUp = async () => {
      try {
        await catchUpSystemEvents(
          (after) => fetchSystemEvents(userId, { after, signal: controller.signal }),
          () => (controller.signal.aborted ? undefined : store().systemHistory.cursor),
          (events, cursor) => {
            store().ingestSystemEvents(events, { cursor });
            store().setSystemHistoryStatus("ready");
          },
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        store().setSystemHistoryStatus(error instanceof SystemEventsUnsupported ? "unsupported" : "unavailable");
      }
    };
    // One read at a time; a reconnect during a read queues exactly one more.
    const schedule = () => {
      if (running) { again = true; return; }
      running = catchUp().finally(() => {
        running = null;
        if (again && !controller.signal.aborted) { again = false; schedule(); }
      });
    };

    const onLive = (event: Event) => {
      const receipt = parseSystemEvent((event as CustomEvent).detail);
      if (receipt) store().ingestSystemEvents([receipt], { live: true });
    };
    const offToasts = watchPersistedToasts(queryClient, userId, (rows) => store().ingestPersistedToasts(rows));
    window.addEventListener(SYSTEM_EVENT_WINDOW_EVENT, onLive);
    const offResync = onAppResync(schedule, undefined, { spread: true });
    schedule();
    return () => {
      controller.abort();
      window.removeEventListener(SYSTEM_EVENT_WINDOW_EVENT, onLive);
      offResync();
      offToasts();
    };
  }, [userId, queryClient]);
}
