"use client";

/**
 * TASK-1745: the durable system event ledger, as the Events log reads it.
 *
 * llm-bawt writes each system event once (`system_events`) and broadcasts the
 * same immutable receipt on the unified stream as `_type: "system_event"`.
 * The client hydrates from the read API and appends live receipts, deduped by
 * the server's event id. The id is a decimal string (BIGSERIAL); compare it
 * numerically, never as text.
 */
import type { NotificationTone } from "./useNotificationStore";

export interface SystemEventReceipt {
  id: string;
  kind: string;
  source: string;
  summary: string;
  tone: NotificationTone;
  user_id: string | null;
  subject_type?: string | null;
  subject_id?: string | null;
  created_at: string;
  action_href?: string | null;
}

export interface SystemEventPage {
  events: SystemEventReceipt[];
  has_more: boolean;
  capability: "ready";
}

/**
 * ready: the ledger answered, so it owns durable history.
 * unsupported: no ledger upstream yet (404/503); TASK-1743's poll history stays.
 * unavailable: the read failed; the Events log says so, poll history stays.
 */
export type SystemHistoryStatus = "idle" | "loading" | "ready" | "unsupported" | "unavailable";

export const SYSTEM_EVENT_WINDOW_EVENT = "app:system-event";
export const SYSTEM_EVENTS_PAGE_LIMIT = 200;
/** A reconnect catch-up reads at most this many pages, then trusts live receipts. */
export const MAX_CATCH_UP_PAGES = 5;

const TONES = new Set<NotificationTone>(["info", "success", "warning", "error"]);

/** A frame or row that is a well-formed receipt, else null (never trust shape). */
export function parseSystemEvent(value: unknown): SystemEventReceipt | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "number" ? String(raw.id) : raw.id;
  if (typeof id !== "string" || !/^\d+$/.test(id)) return null;
  if (typeof raw.summary !== "string" || typeof raw.kind !== "string" || typeof raw.created_at !== "string") return null;
  const href = typeof raw.action_href === "string" && raw.action_href.startsWith("/") ? raw.action_href : null;
  return {
    id,
    kind: raw.kind,
    source: typeof raw.source === "string" ? raw.source : "system",
    summary: raw.summary,
    tone: TONES.has(raw.tone as NotificationTone) ? raw.tone as NotificationTone : "info",
    user_id: typeof raw.user_id === "string" ? raw.user_id : null,
    subject_type: typeof raw.subject_type === "string" ? raw.subject_type : null,
    subject_id: typeof raw.subject_id === "string" ? raw.subject_id : null,
    created_at: raw.created_at,
    action_href: href,
  };
}

export function compareEventIds(a: string, b: string): number {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export class SystemEventsUnsupported extends Error {}

/** One page of the user's ledger. The proxy binds and checks user_id (TASK-1337). */
export async function fetchSystemEvents(
  userId: string,
  { after, limit = SYSTEM_EVENTS_PAGE_LIMIT, signal }: { after?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<SystemEventPage> {
  const params = new URLSearchParams({ user_id: userId, limit: String(limit) });
  if (after) params.set("after", after);
  const res = await fetch(`/api/chat/proxy/v1/system/events?${params.toString()}`, { cache: "no-store", signal });
  if (res.status === 404 || res.status === 503) throw new SystemEventsUnsupported(`system events: ${res.status}`);
  if (!res.ok) throw new Error(`system events: ${res.status}`);
  const body = await res.json() as Partial<SystemEventPage>;
  if (body.capability !== "ready" || !Array.isArray(body.events)) throw new SystemEventsUnsupported("system events: not ready");
  const events = body.events.map(parseSystemEvent).filter((event): event is SystemEventReceipt => event !== null);
  return { events, has_more: body.has_more === true, capability: "ready" };
}
