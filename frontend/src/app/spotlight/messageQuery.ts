/**
 * Spotlight message filters (TASK-1301): `from:<who>` and `in:<bot>` tokens.
 *
 * Pure parsing, no fetches. The tokens live in the query text itself, so
 * every request key (debounce, pagination, stale-response guards) already
 * covers them. The backend owns authority: `from:` resolves to an explicit
 * `bot:<slug>` / `user:<id>` reference here and llm-bawt matches it against
 * its computed author class. Unknown names are sent as typed and come back
 * as an ordinary empty result, never as a guess.
 *
 *   from:byte      → bot:byte   (a known bot slug wins)
 *   from:me        → user:<selected user>
 *   from:alice     → user:alice (anything that isn't a bot)
 *   from:user:x / from:bot:x → explicit, no lookup
 *   in:byte        → only byte's conversations
 *
 * A token with no value (`from:` while typing) is dropped. Repeats: last wins.
 */

import { parseLabelQuery } from "@/lib/taskLabels";

export interface MessageQueryContext {
  botSlugs: readonly string[];
  /** Selected user's entity id, for `from:me`. */
  userId: string | null;
}

export interface AuthorFilter {
  type: "bot" | "user";
  id: string;
}

export interface ParsedMessageQuery {
  /** Free text with filter tokens removed. */
  text: string;
  author?: AuthorFilter;
  inBot?: string;
  /** Set when a token can't be resolved (e.g. `from:me` with no user). */
  error?: string;
}

const TOKEN = /(^|\s)(from|in):(\S*)/gi;

/** True when the query carries a filter key, even an unresolvable one. */
export function hasMessageFilters(query: string): boolean {
  return Array.from(query.matchAll(TOKEN)).some((match) => match[3].length > 0);
}

function resolveAuthor(value: string, context: MessageQueryContext): AuthorFilter | string {
  const explicit = /^(bot|user):(.+)$/i.exec(value);
  if (explicit) return { type: explicit[1].toLowerCase() as AuthorFilter["type"], id: explicit[2] };
  const lower = value.toLowerCase();
  if (lower === "me") {
    return context.userId ? { type: "user", id: context.userId } : "Select a user to search from:me.";
  }
  if (context.botSlugs.includes(lower)) return { type: "bot", id: lower };
  return { type: "user", id: value };
}

export function parseMessageQuery(query: string, context: MessageQueryContext): ParsedMessageQuery {
  const parsed: ParsedMessageQuery = { text: "" };
  for (const [, , key, value] of query.matchAll(TOKEN)) {
    if (!value) continue;
    if (key.toLowerCase() === "in") {
      parsed.inBot = value.toLowerCase();
      continue;
    }
    const author = resolveAuthor(value, context);
    if (typeof author === "string") {
      parsed.error = author;
      delete parsed.author;
    } else {
      parsed.author = author;
      delete parsed.error;
    }
  }
  parsed.text = stripMessageFilters(query);
  return parsed;
}

/** The query with `from:`/`in:` tokens removed: the text that actually matches. */
export function stripMessageFilters(query: string): string {
  return query.replace(TOKEN, "$1").replace(/\s+/g, " ").trim();
}

/** Where to highlight `query` inside `text` (case-insensitive, first hit).
 *  Filter tokens are prefilters, not match text, so they never highlight. */
export function highlightRange(text: string, query: string): [start: number, end: number] | null {
  const term = stripMessageFilters(parseLabelQuery(query).text);
  const index = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  return index < 0 ? null : [index, index + term.length];
}

/** Facet → text: replace every `key:` token with one `key:value` (or remove
 *  it for null). The query text stays the single source of truth, so the
 *  From/In controls and typed tokens can't disagree. */
export function setMessageFilter(query: string, key: "from" | "in", value: string | null): string {
  const rest = query.replace(TOKEN, (match, lead: string, found: string) =>
    found.toLowerCase() === key ? lead : match).replace(/\s+/g, " ").trim();
  return value ? [rest, `${key}:${value}`].filter(Boolean).join(" ") : rest;
}

/** Wire format for llm-bawt's `author` query param. */
export function authorParam(author: AuthorFilter): string {
  return `${author.type}:${author.id}`;
}

/** Short human summary for the Spotlight filter line, e.g. "From byte · In nova". */
export function describeMessageFilters(parsed: ParsedMessageQuery): string {
  return [
    parsed.author ? `From ${parsed.author.type === "user" ? "user " : ""}${parsed.author.id}` : "",
    parsed.inBot ? `In ${parsed.inBot}` : "",
  ].filter(Boolean).join(" · ");
}
