import { MessagesSquare } from "lucide-react";
import type { SearchProvider, SearchResult } from "../SearchProvider";
import { TIME_RANGES } from "../facets";
import { initiatorLabel, parseInitiator, sessionLabel } from "@/app/chat/threads/sessionLabel";

export type SessionStatusFilter = "all" | "active" | "archived";
export interface SessionHit {
  id: string;
  bot_id: string;
  user_id: string;
  /** Legacy stored value; may be an auto copy. Use sessionLabel(). */
  title: string;
  title_source?: string | null;
  first_message_text?: string | null;
  initiated_by?: unknown;
  status: "active" | "archived";
  started_at: string | null;
  ended_at: string | null;
  models: string;
  provider: string;
  has_predecessor: boolean;
  rank: number;
}

export function sessionResult(session: SessionHit): SearchResult {
  const initiatedBy = parseInitiator(session.initiated_by);
  return {
    id: session.id,
    title: sessionLabel({
      title: session.title, titleSource: session.title_source,
      firstMessageText: session.first_message_text, initiatedBy, startedAt: session.started_at,
    }),
    subtitle: [initiatorLabel(initiatedBy) ?? "", session.models || session.provider,
      session.has_predecessor ? "Continues an earlier session" : ""].filter(Boolean).join(" · "),
    href: `/chat/${encodeURIComponent(session.bot_id)}/${encodeURIComponent(session.id)}`,
    timestamp: session.started_at ?? undefined,
    score: session.rank,
    session: { botId: session.bot_id, userId: session.user_id, status: session.status },
  };
}

/** Capturing user + filters in provider identity prevents old-owner rows from
 * surviving a user switch, including a late request or an open details action. */
export function createSessionsProvider(userId: string | null, status: SessionStatusFilter = "all", botId = ""): SearchProvider {
  return {
    id: "sessions", label: "Sessions", icon: MessagesSquare, timeRanges: TIME_RANGES,
    searchEmpty: true,
    async search(query, opts) {
      if (!userId) return { results: [], totalCount: 0 };
      const results: SearchResult[] = [];
      let total: number;
      do {
        opts.signal.throwIfAborted();
        const params = new URLSearchParams({ user: userId, query: query.trim(), status,
          limit: String(Math.min(200, opts.limit - results.length)), offset: String(results.length),
          sort_by: opts.sortBy ?? "relevance" });
        if (botId) params.set("bot_id", botId);
        if (opts.since !== undefined) params.set("since", String(opts.since));
        const response = await fetch(`/api/chat/sessions/search?${params}`, { signal: opts.signal, cache: "no-store" });
        if (!response.ok) throw new Error(`Session search failed (${response.status})`);
        const payload = await response.json() as { sessions: SessionHit[]; total_count: number };
        if (!Array.isArray(payload.sessions) || !Number.isSafeInteger(payload.total_count) || payload.total_count < 0)
          throw new Error("Invalid session search response");
        total = payload.total_count;
        // The API guarantees ownership. Reject malformed/cross-owner payloads
        // rather than rendering them or silently claiming a complete result set.
        for (const session of payload.sessions) {
          if (session.user_id !== userId || !session.id || !session.bot_id || typeof session.title !== "string"
            || !["active", "archived"].includes(session.status)) throw new Error("Invalid session search scope");
          results.push(sessionResult(session));
        }
        if (!payload.sessions.length) break;
      } while (results.length < Math.min(opts.limit, total));
      return { results, totalCount: total };
    },
  };
}
