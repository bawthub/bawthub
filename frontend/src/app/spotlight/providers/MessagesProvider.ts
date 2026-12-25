"use client";

/**
 * Messages provider — Spotlight's cross-bot history search.
 *
 * Hits `/api/chat/history/search_all` which proxies onto llm-bawt's
 * `/v1/history/search_all`. Exposes two match strategies (FTS "Words" and
 * pg_trgm "Exact") and four time
 * ranges (24h / 7d / 30d / All). All facets ship as user-declared
 * capabilities on the provider; Spotlight reads them to decide which
 * controls to render.
 *
 * Deep-link target: `/chat/<bot>?message=<id>`. The chat surface honours
 * the `?message=` anchor and scrolls the row into view (TASK-238 deep
 * link work).
 */

import { Type, Hash } from "lucide-react";
import { MessageSquareText } from "lucide-react";
import type {
  MatchMode,
  SearchOptions,
  SearchProvider,
  SearchProviderResult,
  SearchResult,
} from "../SearchProvider";
import { TIME_RANGES } from "../facets";
import { quoteSafe } from "../refUtils";
import { authorParam, parseMessageQuery, type MessageQueryContext } from "../messageQuery";

interface SearchAllMessage {
  id: string;
  role: string;
  content: string;
  timestamp: number;
  /** Canonical bot slug that owns the conversation. */
  bot_id: string;
  rank: number;
  author?: { display_name?: string; entity_type?: string; entity_id?: string } | null;
  /** llm-bawt's computed author class; null = unknown/legacy/foreign. */
  author_class?: "bot" | "user" | "delivery" | null;
  /** Set on a bot's dream (TASK-4061): the message it came after, which is where the link goes. */
  dream_after?: string | null;
}

/** Display name only for rows the backend could attribute. Role is never
 *  authority: a legacy `user` row is not "You" just because of its role. */
function authorName(m: SearchAllMessage): string {
  return (m.author_class && m.author?.display_name?.trim()) || "Unknown";
}

interface SearchAllResponse {
  query: string;
  messages: SearchAllMessage[];
  /** Unbounded total — the count of all matches regardless of `limit`.
   *  llm-bawt computes this via `COUNT(*) OVER ()` on the union, so the
   *  number is exact, not a "100+" estimate. */
  total_count: number;
}

const SNIPPET_MAX = 140;

function buildSnippet(content: string, query: string): string {
  if (!content) return "";
  const trimmed = content.replace(/\s+/g, " ").trim();
  if (trimmed.length <= SNIPPET_MAX) return trimmed;

  // Center the snippet on the first match if we can find one — otherwise
  // just take the head. Case-insensitive search; the dropdown does the
  // visual highlighting at render time.
  const lower = trimmed.toLowerCase();
  const idx = lower.indexOf(query.toLowerCase());
  if (idx < 0) return trimmed.slice(0, SNIPPET_MAX) + "…";

  const half = Math.floor(SNIPPET_MAX / 2);
  const start = Math.max(0, idx - half);
  const end = Math.min(trimmed.length, start + SNIPPET_MAX);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < trimmed.length ? "…" : "";
  return prefix + trimmed.slice(start, end) + suffix;
}

// ─── Capability declarations ──────────────────────────────────────────────
//
// Each facet's `id` is the value carried in `SearchOptions` and forwarded
// to the upstream API verbatim. Renames here must match the backend route
// and storage layer.

const MATCH_MODES: MatchMode[] = [
  {
    id: "trgm",
    label: "Exact",
    description: "Literal substring search via pg_trgm. Matches the exact characters you typed. Best for IDs, file paths, hyphenated tokens.",
    icon: Hash,
  },
  {
    id: "fts",
    label: "Words",
    description: "Natural-language search. Stems, drops stop-words, ranks by lexeme density. Best for concept queries.",
    icon: Type,
  },
];

/** Capturing the bot catalog + selected user in provider identity resets
 *  results when either changes, so a late response can't resolve `from:me`
 *  against the previous user. */
export function createMessagesProvider(context: MessageQueryContext): SearchProvider {
  return {
    id: "messages",
    label: "Messages",
    icon: MessageSquareText,
    matchModes: MATCH_MODES,
    timeRanges: TIME_RANGES,

    async search(query: string, opts: SearchOptions): Promise<SearchProviderResult> {
      const parsed = parseMessageQuery(query, context);
      if (parsed.error) throw new Error(parsed.error);
      const trimmed = parsed.text;
      // Filters alone are a valid search (newest first); bare text is required otherwise.
      if (!trimmed && !parsed.author && !parsed.inBot) return { results: [], totalCount: 0 };

      // Forward every facet the provider supports. Fall back to the
      // provider's own defaults if Spotlight hasn't sent one — keeps the
      // search functional even before the user touches a facet control.
      const mode = opts.matchMode ?? "trgm";
      // Sort is a global Spotlight facet (recent/oldest/title) applied
      // client-side over the candidate window this fetch returns — so the
      // window has to be the RIGHT candidates, not just the newest rows.
      //
      // This used to hardcode "recent", which threw away the backend's ranking
      // and made broad queries useless: `TASK-654` in fts mode matches 5,154
      // messages (build_fts_query strips the digits/hyphen, so it's really
      // searching "task"), and we'd render the 8 most RECENT of those — none of
      // them the one you wanted. Same query at sort_by=relevance puts the real
      // hit on top. That's the "global search isn't working" report.
      //
      // So: only ask for time-ordering when the user actually asked for it
      // ("Recent" = give me the latest hits). For "Oldest"/"A–Z" the ordering is
      // purely presentational, so fetch the BEST-matching window and let the
      // client reorder it. Caveat worth knowing: "Oldest" therefore means
      // "oldest of the top matches", not "oldest match in all of history" —
      // the backend has no ascending-time mode to ask for.
      const sortBy = opts.sortBy === "recent" ? "recent" : "relevance";
      // The backend (`POST /v1/history/search_all`) declares every parameter as
      // a `Query(...)` param — it reads them from the URL query string, NOT the
      // request body. Sending them as JSON was silently ignored and the required
      // `query` param came back missing (HTTP 422 → "search not working").
      // `since` is sent only when set — omitting means "all time" (unbounded).
      const params = new URLSearchParams({
        query: trimmed,
        limit: String(opts.limit),
        mode,
        sort_by: sortBy,
      });
      if (opts.since !== undefined) params.set("since", String(opts.since));
      if (parsed.author) params.set("author", authorParam(parsed.author));
      if (parsed.inBot) params.set("in_bot", parsed.inBot);

      const res = await fetch(`/api/chat/history/search_all?${params.toString()}`, {
        method: "POST",
        signal: opts.signal,
      });
      if (!res.ok) {
        throw new Error(`Messages search failed with HTTP ${res.status}`);
      }

      const payload = (await res.json()) as SearchAllResponse;
      if (!Array.isArray(payload?.messages)) {
        throw new Error("Messages search returned an invalid payload");
      }

      const results: SearchResult[] = payload.messages.map((m) => {
        const who = authorName(m);
        const snip = buildSnippet(m.content, trimmed);
        return {
          id: m.id,
          title: who,
          author: m.author_class && m.author?.entity_type && m.author.entity_id
            ? { type: m.author.entity_type, id: m.author.entity_id } : undefined,
          subtitle: snip,
          detail: m.content,
          badge: m.bot_id,
          href: `/chat/${encodeURIComponent(m.bot_id)}?message=${encodeURIComponent(m.dream_after ?? m.id)}`,
          timestamp: m.timestamp,
          score: m.rank,
          // Paste-to-bot ref: the message text inline (the gist) plus the
          // matching tool call for additional detail. `before`/`after` are sent
          // explicitly so the bot sees the knobs and can widen them — default
          // `before=0` (the hit is usually the start of what you want) and
          // `after=5` to pull the following replies for context.
          //
          // Lead with "Message from <who>" — NOT "<who>:" — so the string never
          // starts with a bareword+colon, which URL linkifiers (chat composer,
          // mobile paste) mistake for a `scheme:` and encodeURI-mangle.
          copyRef: `Message from ${who}: "${quoteSafe(snip)}" — messages_get_by_id(bot_id="${m.bot_id}", message_id="${m.id}", before=0, after=5)`,
        };
      });

      return {
        results,
        totalCount: typeof payload.total_count === "number" ? payload.total_count : results.length,
      };
    },
  };
}
