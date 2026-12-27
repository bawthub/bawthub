"use client";

import { useLayoutEffect, useRef, useState } from "react";
import NotificationToast from "./NotificationToast";
import { foldedTickerCount } from "./tickerFit";
import type { Notification } from "@/lib/notifications/useNotificationStore";

interface TickerProps {
  notifications: Notification[];
  onOpen: () => void;
  onDismiss: (id: string) => void;
  onDismissRelays: () => void;
  /** Left-aligned and never over 48px tall: the strip over a popup's title. */
  slim?: boolean;
}

/** Every live notice side by side, oldest → newest left to right, centred as
 * one group. When the lane runs out of width, the oldest fold into a count
 * overlaid on the first visible pill, without moving the group. Fit is measured,
 * never assumed: pill widths, gap and lane width come from layout. */
export default function NotificationTicker({ notifications, onOpen, onDismiss, onDismissRelays, slim = false }:TickerProps) {
  const listRef = useRef<HTMLOListElement>(null);
  // Natural widths by notice id; folded notices keep their last measurement.
  const widths = useRef(new Map<string, number>());
  const [folded, setFolded] = useState(0);
  const [laneWidth, setLaneWidth] = useState(0);
  const hidden = Math.min(folded, Math.max(0, notifications.length - 1));
  const shown = notifications.slice(hidden);

  // Re-fit when the lane itself resizes (viewport, rail clearance).
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const observer = new ResizeObserver(() => setLaneWidth(list.clientWidth));
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  // Before paint whenever notices, folding or the lane change: measure what
  // is shown (pill widths change with phase), then fold to fit.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const items = list.querySelectorAll<HTMLElement>(":scope > li");
    items.forEach((item, index) => {
      const notice = notifications[hidden + index];
      if (!notice) return;
      widths.current.set(notice.id, item.getBoundingClientRect().width);
    });
    const live = new Set(notifications.map((notice) => notice.id));
    for (const id of widths.current.keys()) if (!live.has(id)) widths.current.delete(id);
    const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
    const next = foldedTickerCount(
      notifications.map((notice) => widths.current.get(notice.id) ?? 0),
      list.clientWidth, gap,
    );
    setFolded((current) => current === next ? current : next);
  }, [notifications, hidden, laneWidth, slim]);

  return (
    <ol ref={listRef} className={`event-ticker flex w-full items-center gap-3 ${slim ? "justify-start" : "justify-center"}`}>
      {shown.map((notice, index) => (
        <NotificationToast key={notice.id} notification={notice} slim={slim} onOpen={onOpen}
          onDismiss={onDismiss} onDismissRelays={onDismissRelays} foldedCount={index === 0 ? hidden : 0} />
      ))}
    </ol>
  );
}
