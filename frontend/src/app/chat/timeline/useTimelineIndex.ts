"use client";

/** One abortable, shared, bounded query per user/bot/thread/range. */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import { fetchTimelineIndex } from "./timelineApi";
import type { TimelineIndex, TimelinePage } from "@/lib/timelineTypes";
import { localDateKey } from "./timelineDates";
import { buildTimelineMarks, type TimelineMark } from "./timelineMarks";
import { rangeClocks, resolveRange, type TimelineRange } from "./timelineRange";
import { useTimelineWriteInvalidation } from "./useTimelineWriteInvalidation";

const NO_MARKS: TimelineMark[] = [];

/** The viewer's local day. Call from event/select callbacks, never render. */
export function timelineToday(tz: string): string {
  return localDateKey(Date.now() / 1000, tz);
}

export function timelineIndexQuery(userId: string, botId: string, sessionId: string | null, tz: string, range: TimelineRange, olderMonth?: string | null, page?: TimelinePage) {
  const today = timelineToday(tz);
  const window = resolveRange(range, today);
  // Seven calendar days are exact, not seven *active* days. Use the backend's
  // exact-range contract so even an older running backend cannot expand it.
  const mode = page || range.kind === "recent" && range.days <= 7 ? "custom" : range.kind;
  const from = page || range.kind === "all" ? null : window.since;
  const to = page ? null : mode === "custom" ? window.until ?? today : null;
  const clocks = page ? {} : rangeClocks(range);
  return {
    queryKey: ["chat-timeline", userId, botId, sessionId ?? "-", tz, mode, from, to, olderMonth ?? null, clocks.fromTime ?? null, clocks.toTime ?? null,
      page?.before_date ?? null, page?.from_utc ?? null, page?.to_utc ?? null] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchTimelineIndex(userId, botId, sessionId, tz, mode, from, to, signal, olderMonth, clocks, page),
    enabled: userId.length > 0 && botId.length > 0,
    staleTime: Infinity, // durable writes invalidate explicitly; no reopen/pointer polling
    gcTime: 600_000,
  };
}

export interface TimelineIndexState {
  marks: TimelineMark[];
  hasHistory: boolean;
  tz: string;
  index: TimelineIndex | undefined;
  error: Error | null;
  page?: TimelinePage;
  earlier: () => void;
  newest: () => void;
  loading: boolean;
}

export function useTimelineIndex(botId: string, userId: string, sessionId: string | null, range: TimelineRange, enabled = true): TimelineIndexState {
  const tz = useMemo(() => viewerTimeZone(), []);
  const scope = JSON.stringify([botId, userId, sessionId, tz, range]);
  const [cursor, setCursor] = useState<{ scope: string; page: TimelinePage } | null>(null);
  const page = cursor?.scope === scope ? cursor.page : undefined;
  useTimelineWriteInvalidation(userId, botId);
  const options = timelineIndexQuery(userId, botId, sessionId, tz, range, undefined, page);
  const query = useQuery({ ...options, enabled: options.enabled && enabled });
  const marks = useMemo(() => query.data
    ? buildTimelineMarks(query.data, timelineToday(tz), page && query.data.coverage
      ? { since: query.data.coverage.from_date, until: query.data.coverage.to_date, minDays: 0 }
      : resolveRange(range, timelineToday(tz)))
    : NO_MARKS, [query.data, range, tz, page]);
  return {
    marks,
    index: query.data,
    hasHistory: !!(query.data?.days.length || query.data?.coverage?.overview.length),
    tz,
    error: query.error,
    page,
    loading: query.isFetching,
    earlier: () => {
      const index = query.data;
      if (index?.coverage?.older_before_date && index.from_utc !== undefined && index.to_utc !== undefined) {
        setCursor({ scope, page: { before_date: index.coverage.older_before_date, from_utc: index.from_utc, to_utc: index.to_utc } });
      }
    },
    newest: () => { setCursor(null); },
  };
}
