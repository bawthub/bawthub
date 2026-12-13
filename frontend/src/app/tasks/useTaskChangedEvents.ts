"use client";

// TASK-1396: the one client handler for task_changed. dispatchUnifiedEvent
// re-emits the event as `app:task-changed`; this hook batches those and
// refreshes the affected task queries. An app:resync refreshes every task
// view, since a tab that was disconnected or asleep may have missed events.

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { onAppResync } from "../chat/stream/appResync";
import {
  TASK_CHANGED_WINDOW_EVENT, applyBlockedCount, createTaskChangeCoalescer, invalidateTaskQueries, taskChangedBlockedCount, taskChangedIds,
} from "./taskChangedEvents";

/** Mount once, beside the app-level event stream. */
export function useTaskChangedEvents(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    // TASK-3180: whether some event in the pending batch lacked the BLOCKED
    // total (an older publisher, or a resync); then the badge re-counts.
    let countMissing = false;
    const coalescer = createTaskChangeCoalescer((ids) => {
      const known = !countMissing;
      countMissing = false;
      invalidateTaskQueries(queryClient, ids, known);
    });
    const onTaskChanged = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const blocked = taskChangedBlockedCount(detail);
      // An unstamped event, or a stale stamp (arrived after a newer one),
      // carries no usable count: an older stamp means a newer count is
      // already applied, so only a missing one needs the re-count.
      if (blocked === null) countMissing = true;
      else applyBlockedCount(queryClient, blocked);
      coalescer.push(taskChangedIds(detail));
    };
    window.addEventListener(TASK_CHANGED_WINDOW_EVENT, onTaskChanged);
    // TASK-1184: every connect, reconnect, wake and network return.
    const offResync = onAppResync(() => { countMissing = true; coalescer.push(null); });
    return () => {
      window.removeEventListener(TASK_CHANGED_WINDOW_EVENT, onTaskChanged);
      offResync();
      coalescer.dispose();
    };
  }, [queryClient]);
}
