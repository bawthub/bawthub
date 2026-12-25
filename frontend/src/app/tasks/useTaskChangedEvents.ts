"use client";

// TASK-1396: the one client handler for task_changed. dispatchUnifiedEvent
// re-emits the event as `app:task-changed`; this hook batches those and
// refreshes the affected task queries. An app:resync refreshes every task
// view, since a tab that was disconnected or asleep may have missed events.

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { onAppResync } from "../chat/stream/appResync";
import { applyGridChanges, type GridChange } from "@/app/(app)/(dashboard)/tasks/_components/useTasksGrid";
import {
  DELIVERY_WINDOW_EVENT, TASK_CHANGED_WINDOW_EVENT, applyBlockedCount, applyDispatchDelivery, createTaskChangeCoalescer, invalidateTaskQueries, taskChangedBlockedCount, taskChangedIds, taskChangedRows,
} from "./taskChangedEvents";

/** Mount once, beside the app-level event stream. */
export function useTaskChangedEvents(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    // TASK-3180: whether some event in the pending batch lacked the BLOCKED
    // total (an older publisher, or a resync); then the badge re-counts.
    let countMissing = false;
    // TASK-3987: likewise for the changed board rows; without them the grid reloads.
    let rowsMissing = false;
    let changes: GridChange[] = [];
    const coalescer = createTaskChangeCoalescer((ids) => {
      const known = { blockedCount: !countMissing, gridRows: !rowsMissing };
      applyGridChanges(queryClient, changes);
      countMissing = false;
      rowsMissing = false;
      changes = [];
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
      const change = taskChangedRows(detail);
      if (change) changes.push(change);
      else rowsMissing = true;
      coalescer.push(taskChangedIds(detail));
    };
    const onDelivery = (event: Event) => applyDispatchDelivery(queryClient, (event as CustomEvent).detail);
    window.addEventListener(TASK_CHANGED_WINDOW_EVENT, onTaskChanged);
    window.addEventListener(DELIVERY_WINDOW_EVENT, onDelivery);
    // TASK-1184: every connect, reconnect, wake and network return.
    const offResync = onAppResync(() => { countMissing = true; rowsMissing = true; coalescer.push(null); }, undefined, { spread: true });
    return () => {
      window.removeEventListener(TASK_CHANGED_WINDOW_EVENT, onTaskChanged);
      window.removeEventListener(DELIVERY_WINDOW_EVENT, onDelivery);
      offResync();
      coalescer.dispose();
    };
  }, [queryClient]);
}
