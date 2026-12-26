import { requestJson } from "@/lib/apiClient";
import type { TimelineIndex, TimelinePrompts, TimelinePage } from "@/lib/timelineTypes";

function scopeParams(userId: string, botId: string, sessionId: string | null, tz: string): URLSearchParams {
  const params = new URLSearchParams({ userId, bot_id: botId, tz });
  if (sessionId) params.set("session_id", sessionId);
  return params;
}

const getJson = <T>(url: string, signal?: AbortSignal): Promise<T> => requestJson<T>(url, { signal }, "Timeline unavailable");

export function fetchTimelineIndex(
  userId: string, botId: string, sessionId: string | null, tz: string,
  mode: string, from: string | null, to: string | null, signal?: AbortSignal,
  overviewBefore?: string | null,
  clocks: { fromTime?: string; toTime?: string } = {},
  page?: TimelinePage,
): Promise<TimelineIndex> {
  const params = scopeParams(userId, botId, sessionId, tz);
  params.set("mode", mode);
  if (from) params.set("from_date", from);
  if (to) params.set("to_date", to);
  if (overviewBefore) params.set("overview_before", overviewBefore);
  if (clocks.fromTime) params.set("from_time", clocks.fromTime);
  if (clocks.toTime) params.set("to_time", clocks.toTime);
  if (page) {
    params.set("before_date", page.before_date);
    params.set("from_utc", String(page.from_utc));
    params.set("to_utc", String(page.to_utc));
  }
  return getJson(`/api/chat/timeline?${params}`, signal);
}

/** One bounded detail request for a settled conversation/day. */
export function fetchTimelinePrompts(
  userId: string, botId: string, sessionId: string | null, tz: string, date: string,
  signal?: AbortSignal,
  bounds?: { from_utc?: number; to_utc?: number },
): Promise<TimelinePrompts> {
  const params = scopeParams(userId, botId, sessionId, tz);
  params.set("date", date);
  if (bounds?.from_utc !== undefined && bounds.to_utc !== undefined) {
    params.set("from_utc", String(bounds.from_utc));
    params.set("to_utc", String(bounds.to_utc));
  }
  return getJson(`/api/chat/timeline/detail?${params}`, signal);
}

/** Shared by settled conversation cards and explicitly opened calendar briefs.
 * Revisions cover stored summaries, history and current task links. Reopens
 * after a minute revalidate even when a remote summary write had no local event;
 * no timers/polling or hover-driven requests.
 */
export function timelineDetailQuery(
  userId: string, botId: string, sessionId: string | null, tz: string, date: string,
  index?: Pick<TimelineIndex, "from_utc" | "to_utc" | "version">,
) {
  return {
    queryKey: ["chat-timeline-detail", userId, botId, sessionId ?? "-", tz, date,
      index?.from_utc ?? null, index?.to_utc ?? null, index?.version ?? ""] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchTimelinePrompts(userId, botId, sessionId, tz, date, signal, index),
    staleTime: 60_000,
    gcTime: 300_000,
  };
}
