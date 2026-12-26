"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import NotificationItem from "./NotificationItem";
import { MAX_NOTIFICATION_HISTORY, useNotificationStore, type Notification, type NotificationEvent } from "@/lib/notifications/useNotificationStore";

/** Scroll ownership is local to this log, never the chat transcript. */
export default function NotificationFeed({ history, notifications, onDismiss }: {
  history: NotificationEvent[];
  notifications: Notification[];
  onDismiss: (id: string) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ sequence: string; offset: number } | null>(null);
  const [following, setFollowing] = useState(true);
  const [readThrough, setReadThrough] = useState(0);
  const latest = history.at(-1)?.sequence ?? 0;
  const unseen = following ? 0 : history.filter((event) => event.sequence > readThrough).length;
  const latestById = new Map(history.map((event) => [event.id, event.sequence]));
  const retriedIds = new Set(history.map((event) => event.relay?.retryOfDeliveryId).filter((id): id is string => !!id));
  const activeIds = new Set(notifications.map((notice) => notice.id));
  // TASK-1745: once the durable ledger answers, history outlives this visit.
  const ledger = useNotificationStore((s) => s.systemHistory.status);
  const scope = ledger === "ready" ? "saved history" : "this visit";

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    if (following) {
      el.scrollTop = el.scrollHeight;
    } else if (anchor.current) {
      // The bounded history may drop rows above the reader. Hold the same row
      // at the same pixel instead of moving their reading position with it.
      const row = el.querySelector<HTMLElement>(`[data-event-sequence="${anchor.current.sequence}"]`);
      if (row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.current.offset;
    }
  }, [latest, following]);

  return (
    <>
      <div ref={viewport} id="notification-event-log" role="region" aria-label="Event history" tabIndex={0}
        className="max-h-[min(32dvh,19rem)] overflow-y-auto overscroll-contain [overflow-anchor:none] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-300"
        onScroll={(event) => {
          const el = event.currentTarget;
          const atBottom = el.scrollHeight - el.clientHeight - el.scrollTop < 24;
          const top = el.getBoundingClientRect().top;
          const row = Array.from(el.querySelectorAll<HTMLElement>("[data-event-sequence]"))
            .find((item) => item.getBoundingClientRect().bottom > top);
          anchor.current = row ? { sequence: row.dataset.eventSequence!, offset: row.getBoundingClientRect().top - top } : null;
          if (following || atBottom) setReadThrough(latest);
          setFollowing(atBottom);
        }}>
        <ol>
          {history.length === 0 && <li className="px-3 py-6 text-center text-body text-white/60">{ledger === "ready" ? "No events recorded yet." : "No events recorded this visit yet."}</li>}
          {history.map((event) => (
            <NotificationItem key={event.sequence} notification={event}
              active={activeIds.has(event.id) && latestById.get(event.id) === event.sequence}
              relayActionable={latestById.get(event.id) === event.sequence &&
                !retriedIds.has(event.relay?.deliveryId ?? "")}
              onDismiss={onDismiss} />
          ))}
        </ol>
      </div>
      <div className="flex min-h-11 items-center justify-between gap-2 border-t border-white/10 px-3 text-caption text-white/60">
        <span>{following ? "Following latest" : "Scroll paused"} · {scope}{ledger === "unavailable" && " · saved history unavailable"}</span>
        {!following && (
          <button type="button" onClick={() => { setReadThrough(latest); setFollowing(true); }}
            className="flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sky-200 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-sky-300">
            <ArrowDown className="h-3.5 w-3.5" />{unseen > 0 ? `${unseen} new` : "Latest"}
          </button>
        )}
        {following && <span className="tabular-nums">{history.length} / {MAX_NOTIFICATION_HISTORY}</span>}
      </div>
    </>
  );
}
