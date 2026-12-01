"use client";

/**
 * "You are here" source for the Chat Timeline rail (TASK-971): the range of
 * conversation marks whose time span overlaps the transcript rows currently
 * visible in the scroll container.
 *
 * Read-only against the transcript — it never writes scrollTop (the scroll
 * controller is the single writer). Measures at most once per frame on scroll
 * and only sets state when the mark range actually changes, so scrolling
 * within a conversation re-renders nothing.
 */

import { useEffect, useMemo, useState, type RefObject } from "react";
import { parseTimestamp } from "../history/messageMerge";
import type { Message } from "../messageTypes";
import { visibleMarkRange, type TimelineMark } from "./timelineMarks";

export function useTimelineViewportSpan(
  scrollContainerRef: RefObject<HTMLElement | null>,
  messages: readonly Message[],
  marks: readonly TimelineMark[],
): [number, number] | null {
  const tsById = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of messages) {
      if (!m.id || m.timestamp == null) continue;
      const ts = parseTimestamp(m.timestamp);
      if (ts != null) map.set(m.id, ts);
    }
    return map;
  }, [messages]);
  const [range, setRange] = useState<[number, number] | null>(null);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const box = el.getBoundingClientRect();
      let lo = Infinity;
      let hi = -Infinity;
      // The live pending turn renders below the virtual rows, so while it
      // fills the viewport no row intersects; fall back to the nearest row
      // above (rows are chronological, so that is the conversation being read).
      let aboveBottom = -Infinity;
      let aboveTs: number | null = null;
      el.querySelectorAll<HTMLElement>("[data-msg-id]").forEach((row) => {
        const ts = tsById.get(row.dataset.msgId ?? "");
        if (ts == null) return;
        const r = row.getBoundingClientRect();
        if (r.bottom < box.top) {
          if (r.bottom > aboveBottom) {
            aboveBottom = r.bottom;
            aboveTs = ts;
          }
          return;
        }
        if (r.top > box.bottom) return;
        if (ts < lo) lo = ts;
        if (ts > hi) hi = ts;
      });
      if (lo === Infinity && aboveTs != null) lo = hi = aboveTs;
      const next = lo === Infinity ? null : visibleMarkRange(marks, lo, hi);
      setRange((prev) => (prev?.[0] === next?.[0] && prev?.[1] === next?.[1] ? prev : next));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    schedule();
    el.addEventListener("scroll", schedule, { passive: true });
    return () => {
      el.removeEventListener("scroll", schedule);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scrollContainerRef, tsById, marks]);

  return range;
}
