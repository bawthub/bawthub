"use client";

// TASK-1396: the one client handler for task_changed. dispatchUnifiedEvent
// re-emits the event as `app:task-changed`; this hook batches those and
// refreshes the affected task queries. An app:resync refreshes every task
// view, since a tab that was disconnected or asleep may have missed events.

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { onAppResync } from "../chat/stream/appResync";
import {
  TASK_CHANGED_WINDOW_EVENT, createTaskChangeCoalescer, invalidateTaskQueries, taskChangedIds,
} from "./taskChangedEvents";

/** Mount once, beside the app-level event stream. */
export function useTaskChangedEvents(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    const coalescer = createTaskChangeCoalescer((ids) => invalidateTaskQueries(queryClient, ids));
    const onTaskChanged = (event: Event) => coalescer.push(taskChangedIds((event as CustomEvent).detail));
    window.addEventListener(TASK_CHANGED_WINDOW_EVENT, onTaskChanged);
    // TASK-1184: every connect, reconnect, wake and network return.
    const offResync = onAppResync(() => coalescer.push(null));
    return () => {
      window.removeEventListener(TASK_CHANGED_WINDOW_EVENT, onTaskChanged);
      offResync();
      coalescer.dispose();
    };
  }, [queryClient]);
}
