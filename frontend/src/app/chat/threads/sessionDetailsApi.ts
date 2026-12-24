import { parseInitiator, sessionLabel } from "./sessionLabel";

export interface ContinuityRecord {
  version: number;
  status: "prepared" | "restored" | "failed" | "empty";
  captured_at: number;
  completed_at?: number;
  model?: string | null;
  settings: Record<string, unknown>;
  source_message_ids: (string | null)[];
  shortened_indices: number[];
  summary_count: number;
  message_count: number;
  approx_tokens: number;
  oldest_timestamp: number | null;
  newest_timestamp: number | null;
}

export interface SessionDetails {
  session: {
    id: string;
    bot_id: string;
    user_id: string | null;
    started_at: string | null;
    ended_at: string | null;
    archived_at: string | null;
    status: string;
    first_message_text?: string | null;
    initiated_by?: unknown;
    session_metadata: Record<string, unknown> & {
      title?: string;
      title_source?: string;
      agent_session_key_models?: Record<string, string>;
      reset_predecessor_ids?: string[];
      reset_successor_id?: string;
      reset_at?: number;
    };
  };
  continuity: ContinuityRecord | null;
  messages: ContinuitySource[];
  total_count: number;
  offset: number;
  has_more: boolean;
}

export interface ContinuitySource {
  index: number;
  id: string | null;
  available: boolean;
  shortened: boolean;
  role?: string;
  content?: string;
  timestamp?: number;
  session_id?: string;
}

export function sessionDetailsUrl({ sessionId, messageId, botId, userId, offset = 0, limit = 50 }: {
  sessionId?: string; messageId?: string; botId: string; userId: string | null; offset?: number; limit?: number;
}): string {
  const query = new URLSearchParams({ bot_id: botId, limit: String(limit), offset: String(offset) });
  if (userId) query.set("user", userId);
  const reference = messageId ? `by-message/${encodeURIComponent(messageId)}` : encodeURIComponent(sessionId ?? "");
  return `/api/chat/sessions/${reference}/details?${query}`;
}

export async function fetchSessionDetails(url: string, signal?: AbortSignal): Promise<SessionDetails> {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(response.status === 404 || response.status === 410
    ? "This session is no longer available."
    : "Session details couldn’t be loaded. Try again.");
  return response.json() as Promise<SessionDetails>;
}

export function sessionRecordPresentation(
  metadata: unknown, continuityModel?: unknown,
  session?: { first_message_text?: string | null; initiated_by?: unknown; started_at?: string | null },
) {
  const meta = metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? metadata as Record<string, unknown> : {};
  const models = meta.agent_session_key_models;
  const storedModel = models && typeof models === "object" && !Array.isArray(models)
    ? Object.values(models).find((value): value is string => typeof value === "string" && !!value.trim()) : undefined;
  return {
    // The shared label rule, date fallback included; only a session that has
    // not loaded yet reads "Conversation session".
    title: session
      ? sessionLabel({
        title: meta.title as string | null | undefined,
        titleSource: meta.title_source as string | null | undefined,
        firstMessageText: session.first_message_text,
        initiatedBy: parseInitiator(session.initiated_by),
        startedAt: session.started_at,
      })
      : "Conversation session",
    model: typeof continuityModel === "string" && continuityModel.trim() ? continuityModel : storedModel,
    predecessors: Array.isArray(meta.reset_predecessor_ids)
      ? meta.reset_predecessor_ids.filter((value): value is string => typeof value === "string" && !!value.trim()) : [],
    successor: typeof meta.reset_successor_id === "string" && meta.reset_successor_id.trim() ? meta.reset_successor_id : null,
    resetAt: typeof meta.reset_at === "number" && Number.isFinite(meta.reset_at) ? meta.reset_at : null,
  };
}

export function isSessionResetReceipt(content: string): boolean {
  return /^(?:New conversation started|Session reset)\.(?:\s|$)/.test(content.trim());
}

/** A reset action needs recorded sources, not merely a session or receipt text.
 * Missing/deleted source rows still count: the viewer explains their absence.
 */
export function hasRecordedContinuity(details: SessionDetails | undefined): boolean {
  const continuity = details?.continuity;
  return !!continuity && continuity.status !== "empty"
    && Array.isArray(continuity.source_message_ids)
    && continuity.source_message_ids.length > 0;
}

export function continuityStatusLabel(status: ContinuityRecord["status"]): string {
  switch (status) {
    case "restored": return "Context restored";
    case "prepared": return "Context selected · restoration unconfirmed";
    case "failed": return "Context restoration failed";
    case "empty": return "No earlier messages selected";
  }
}
