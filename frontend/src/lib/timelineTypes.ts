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

/** Cursor pages keep the initial selected epochs, including midnight/DST clocks. */
export interface TimelinePage {
  before_date: string;
  from_utc: number;
  to_utc: number;
}
