/**
 * Message lookup results (TASK-1556): messages_find, messages_context and
 * messages_get_by_id, parsed into view models plus a header summary each.
 * React-free.
 */

import { asRecord, clip, finishedResult, num, plural, records, str, toolArgs, unwrapToolResult, type Json } from "./parse";

export interface MessageRow {
  id: string;
  /** Bot whose conversation holds the message, when known. */
  bot?: string;
  session?: string;
  /** ISO time. */
  at?: string;
  /** `user`, `assistant`, `bot:<slug>` or another role word. */
  speaker?: string;
  text: string;
  /** More text exists than is shown. */
  more: boolean;
  /** Search hits in this message (messages_find). */
  hits?: number;
}

export interface FindView {
  total: number;
  rung?: string;
  bots: [string, number][];
  best: MessageRow[];
  latest: MessageRow[];
  /** Bots' matching dreams, apart from the messages (TASK-4061). */
  dreams: MessageRow[];
  /** Why a `no_match` came back empty (`exhausted`, `page_limit`, ...). */
  noMatchReason?: string;
}

export interface ThreadView {
  anchor: MessageRow;
  before: MessageRow[];
  after: MessageRow[];
  /** Older or newer messages exist beyond the ones shown. */
  moreBefore: boolean;
  moreAfter: boolean;
}

/** The tools speak of the bot itself as `bot`; records elsewhere say `assistant`. */
function speakerOf(raw: Json): string | undefined {
  const author = asRecord(raw.author);
  if (author?.entity_type === "bot" && str(author.entity_id)) return `bot:${author.entity_id}`;
  const speaker = str(raw.speaker) ?? str(raw.role);
  return speaker === "bot" ? "assistant" : speaker;
}

function isoTime(raw: Json): string | undefined {
  const text = str(raw.ts) ?? str(raw.at);
  if (text) return text;
  const seconds = num(raw.timestamp);
  if (seconds == null) return undefined;
  const date = new Date(seconds * 1000);
  // Finite but outside the Date range (e.g. 1e100) is Invalid Date, and
  // toISOString would throw while the header parses.
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** A stored tool-results turn ("[Tool Results]\n[tool]\n<raw JSON>…") reads as
 *  "Tool result: tool, tool" instead of its raw JSON (TASK-3260). */
export function toolResultsLabel(text: string): string | null {
  if (!text.startsWith("[Tool Results]")) return null;
  const tools = [...text.matchAll(/^\[([A-Za-z0-9_.:-]+)\]\s*$/gm)]
    .map((m) => m[1].replace(/^mcp__[^_]+(?:_[^_]+)*?__/, ""));
  const names = [...new Set(tools)];
  return names.length ? `Tool result: ${names.join(", ")}` : "Tool result";
}

export function parseMessageRow(value: unknown, bot?: string): MessageRow | null {
  const raw = asRecord(value);
  const id = raw?.id == null ? undefined : String(raw.id);
  if (!raw || !id) return null;
  const body = str(raw.content) ?? str(raw.snippet) ?? "";
  const text = toolResultsLabel(body) ?? body;
  return {
    id,
    bot: str(raw.bot) ?? bot,
    session: str(raw.session) ?? str(raw.session_id),
    at: isoTime(raw),
    speaker: speakerOf(raw),
    text,
    more: raw.truncated === true,
    hits: num(raw.hits),
  };
}

function messageRows(value: unknown, bot?: string): MessageRow[] {
  return records(value).map((item) => parseMessageRow(item, bot)).filter((row): row is MessageRow => row !== null);
}

function findShape(value: unknown): FindView | null {
  const raw = asRecord(value);
  // TASK-3342: an empty search, or a `handle` page past the end, is a normal empty result.
  if (raw?.status === "no_match" && raw.error == null) {
    return { total: 0, bots: [], best: [], latest: [], dreams: messageRows(raw.dreams), noMatchReason: str(raw.reason) };
  }
  if (!raw || !(Array.isArray(raw.best) || Array.isArray(raw.latest)) || !("rung" in raw || "facets" in raw)) return null;
  const facet = asRecord(asRecord(raw.facets)?.bot) ?? {};
  const bots = Object.entries(facet)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number")
    .sort((a, b) => b[1] - a[1]);
  const best = messageRows(raw.best);
  const latest = messageRows(raw.latest);
  return { total: num(raw.total) ?? best.length + latest.length, rung: str(raw.rung), bots, best, latest, dreams: messageRows(raw.dreams) };
}

function contextShape(value: unknown): ThreadView | null {
  const raw = asRecord(value);
  const neighbors = asRecord(raw?.neighbors);
  const anchor = parseMessageRow(raw?.anchor);
  if (!raw || !neighbors || !anchor) return null;
  return {
    anchor,
    before: messageRows(neighbors.before, anchor.bot),
    after: messageRows(neighbors.after, anchor.bot),
    moreBefore: raw.more_before != null,
    moreAfter: raw.more_after != null,
  };
}

function byIdShape(bot?: string) {
  return (value: unknown): ThreadView | null => {
    const raw = asRecord(value);
    // TASK-3342: with before=0 and after=0 (the default) the tool returns the bare message.
    if (raw && !("message" in raw) && "content" in raw && "role" in raw) {
      const anchor = parseMessageRow(raw, bot);
      return anchor ? { anchor, before: [], after: [], moreBefore: false, moreAfter: false } : null;
    }
    const message = asRecord(raw?.message);
    if (!raw || !message || !("content" in message) || !Array.isArray(raw.before) || !Array.isArray(raw.after)) return null;
    const anchor = parseMessageRow(message, bot);
    if (!anchor) return null;
    return { anchor, before: messageRows(raw.before, bot), after: messageRows(raw.after, bot), moreBefore: false, moreAfter: false };
  };
}

/** A message as a closed card names it. A dream's text shows only once opened. */
const quoted = (row: MessageRow) => row.speaker === "dream" ? "a dream" : row.text ? `“${clip(row.text, 60)}”` : null;

export const parseMessagesFind = (raw: unknown) => unwrapToolResult(raw, findShape);
export const parseMessagesContext = (raw: unknown) => unwrapToolResult(raw, contextShape);
/** messages_get_by_id reads the conversation of `args.bot_id`. */
export function parseMessageById(raw: unknown, args?: unknown): ThreadView | null {
  return unwrapToolResult(raw, byIdShape(str(toolArgs(args).bot_id)));
}

/**
 * TASK-3260: messages_get, messages_preview_recent and messages_search_all
 * return a plain list of messages; messages_add returns the one it stored.
 */
function listShape(bot?: string) {
  return (value: unknown): MessageRow[] | null => {
    if (Array.isArray(value)) {
      const rows = messageRows(value, bot);
      return rows.length === value.length ? rows : null;
    }
    const raw = asRecord(value);
    if (!raw || !("content" in raw) || !("role" in raw)) return null;
    const row = parseMessageRow(raw, bot);
    return row ? [row] : null;
  };
}

export function parseMessageList(raw: unknown, args?: unknown): MessageRow[] | null {
  return unwrapToolResult(raw, listShape(str(toolArgs(args).bot_id)));
}

type Call = { status?: string; error?: boolean; result?: unknown; arguments?: unknown };

export function messageListSummary(call: Call): string | null {
  const rows = finishedResult(call, (raw) => parseMessageList(raw, call.arguments));
  if (!rows) return null;
  return (rows.length === 1 && quoted(rows[0])) || plural(rows.length, "message");
}

export function messagesFindSummary(call: Call): string | null {
  const view = finishedResult(call, parseMessagesFind);
  if (!view) return null;
  const bots = view.bots.slice(0, 3).map(([bot, count]) => `${bot} ${count}`);
  return [plural(view.total, "hit"), bots.join(", ")].filter(Boolean).join(" · ");
}

function threadSummary(view: ThreadView | null): string | null {
  if (!view) return null;
  const around = view.before.length + view.after.length;
  const text = quoted(view.anchor) ?? view.anchor.id;
  return around > 0 ? `${text} · +${around} around` : text;
}

export function messagesContextSummary(call: Call): string | null {
  return threadSummary(finishedResult(call, parseMessagesContext));
}

export function messageByIdSummary(call: Call): string | null {
  return threadSummary(finishedResult(call, (raw) => parseMessageById(raw, call.arguments)));
}
