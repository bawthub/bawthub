/**
 * Chat Timeline data contract (TASK-971) — mirrors llm-bawt
 * `schemas_history_timeline.py` (TASK-980). The Hono timeline routes add
 * trusted user scope before forwarding to llm-bawt.
 */

/** One thread's messages within one day: a conversation blip on the rail. */
export interface TimelineSegment {
  session_id: string;
  /** Jump target: the thread's first message that day. */
  first_message_id: string;
  first_ts: number;
  last_ts: number;
  message_count: number;
  user_prompt_count: number;
  continued?: boolean;
  task_refs?: string[];
  task_anchors?: { id: string; ts: number; task_refs: string[] }[];
}

export interface TimelineDay {
  /** YYYY-MM-DD, local to the requested tz. */
  date: string;
  /** Safe stored excerpts for this day's active conversations, not day completeness. */
  summary_count?: number;
  first_message_id: string;
  first_ts: number;
  last_ts: number;
  message_count: number;
  user_prompt_count: number;
  /** Same order as `segments`. */
  session_ids: string[];
  /** Chronological by first message. */
  segments: TimelineSegment[];
}

export interface TimelineSession {
  id: string;
  title: string | null;
  label_source: "title" | "first_prompt" | "none";
  /** Bounded in the index; full canonical text in explicitly loaded session detail. */
  first_message_text?: string | null;
  label_truncated?: boolean;
  initiated_by?: unknown;
  first_message_id: string;
  first_ts: number;
  last_ts: number;
  message_count: number;
  status: string | null;
}

export interface TimelineIndex {
  bot_id: string;
  user_id?: string;
  session_id: string | null;
  tz: string;
  from_utc?: number;
  to_utc?: number;
  coverage?: { from_date: string; to_date: string; mode: string; segments_complete: boolean;
    overview: { month: string; messages: number }[]; overview_has_older: boolean; older_month: string | null;
    loaded_from_utc?: number; loaded_to_utc?: number; has_more?: boolean;
    older_before_date?: string | null; segment_limit?: number };
  tasks?: Record<string, { shortId: string; title: string; status: string }>;
  session_links?: Record<string, { session_only: string[]; unavailable: string[] }>;
  /** Opaque composed revision: message, title, and task changes. */
  version: string;
  days: TimelineDay[];
  sessions: TimelineSession[];
}

export interface TimelinePrompt {
  id: string;
  ts: number;
  session_id: string | null;
  snippet: string;
}

export interface TimelinePrompts {
  prompts: TimelinePrompt[];
  truncated: boolean;
  session?: TimelineSession | null;
  summaries?: TimelineStoredSummary[];
  summaries_truncated?: boolean;
}

export interface TimelineStoredSummary {
  id: string;
  session_id: string;
  source_first_message_id?: string | null;
  excerpt: string;
  source_start_utc: number | null;
  source_end_utc: number | null;
  source_message_count: number | null;
  /** Recorded sources fit the selected day, or wider/unknown conversation context. */
  coverage: "day" | "conversation";
  truncated: boolean;
}

/** The viewer's IANA zone — day buckets are computed server-side in it. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function scopeParams(userId: string, botId: string, sessionId: string | null, tz: string): URLSearchParams {
  const params = new URLSearchParams({ userId, bot_id: botId, tz });
  if (sessionId) params.set("session_id", sessionId);
  return params;
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: unknown } | null;
    throw new Error(typeof body?.error === "string" ? body.error : `Timeline unavailable (${response.status})`);
  }
  return (await response.json()) as T;
}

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

/** Cursor pages keep the initial selected epochs, including midnight/DST clocks. */
export interface TimelinePage {
  before_date: string;
  from_utc: number;
  to_utc: number;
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
