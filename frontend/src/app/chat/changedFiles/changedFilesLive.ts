/**
 * TASK-3207: a conversation's changed-file list, patched from
 * `changed_files_changed` frames.
 *
 * llm-bawt publishes the same body GET /v1/turn-changed-files/uncommitted
 * returns (commit and cleared evidence applied). It does this after every
 * turn end, for the turn's conversation and for any watched conversation
 * whose list moved (a commit or worktree merge/delete in another bot's turn),
 * and after a commit acknowledgement or an ignore/restore decision. The frames
 * arrive only on the owner's row stream. `at` and the read's `as_of` share
 * llm-bawt's clock: a replay or slow read older than the cache changes nothing.
 * A body too large for one frame arrives as ordered chunk frames that
 * `assembleChangedFilesChunk` joins; nothing about a large list triggers a read.
 */
import type { ChangedFileEntry, ConversationChangedFilesResult, ConversationChangedFilesSummary } from "./types";

export const CHANGED_FILES_CHANGED_WINDOW_EVENT = "app:changed-files-changed";

export interface ChangedFilesChangedEvent {
  bot_id: string;
  user_id: string;
  session_id: string;
  active: boolean;
  at: number;
  summary: ConversationChangedFilesSummary;
  other_summary: ConversationChangedFilesSummary;
}

export function parseChangedFilesChanged(detail: unknown): ChangedFilesChangedEvent | null {
  const raw = detail as Record<string, unknown> | null;
  if (!raw || raw._type !== "changed_files_changed" || typeof raw.at !== "number") return null;
  if (typeof raw.bot_id !== "string" || typeof raw.user_id !== "string" || typeof raw.session_id !== "string") return null;
  const isSummary = (value: unknown) => !!value && typeof value === "object"
    && Array.isArray((value as ConversationChangedFilesSummary).files)
    && Array.isArray((value as ConversationChangedFilesSummary).turn_ids);
  if (!isSummary(raw.summary) || !isSummary(raw.other_summary)) return null;
  return {
    bot_id: raw.bot_id, user_id: raw.user_id, session_id: raw.session_id,
    active: raw.active === true, at: raw.at,
    summary: raw.summary as ConversationChangedFilesSummary,
    other_summary: raw.other_summary as ConversationChangedFilesSummary,
  };
}

/** Partial chunked bodies by chunk id; bounded, oldest dropped first. */
const MAX_ASSEMBLIES = 8;
const assemblies = new Map<string, { count: number; parts: string[]; received: number }>();

/**
 * One frame in, the whole frame out: a plain frame passes through, a chunk
 * returns null until its last part arrives, then the parsed full event (codex
 * r2: oversized pending lists travel over the stream, never as a read hint).
 * A malformed or missing chunk drops that body; app:resync repairs it.
 */
export function assembleChangedFilesChunk(detail: unknown): unknown {
  const raw = detail as { _type?: unknown; chunk?: { id?: unknown; index?: unknown; count?: unknown }; data?: unknown } | null;
  if (!raw || raw._type !== "changed_files_changed" || !raw.chunk) return detail;
  const { id, index, count } = raw.chunk;
  if (typeof id !== "string" || typeof index !== "number" || typeof count !== "number"
    || typeof raw.data !== "string" || index < 0 || index >= count || count > 1000) return null;
  let entry = assemblies.get(id);
  if (!entry) {
    entry = { count, parts: new Array<string>(count), received: 0 };
    assemblies.set(id, entry);
    while (assemblies.size > MAX_ASSEMBLIES) assemblies.delete(assemblies.keys().next().value as string);
  }
  if (entry.count !== count) return null;
  if (entry.parts[index] === undefined) entry.received += 1;
  entry.parts[index] = raw.data;
  if (entry.received < count) return null;
  assemblies.delete(id);
  try {
    return JSON.parse(entry.parts.join(""));
  } catch {
    return null;
  }
}

/**
 * Whether a conversation cache (keyed by its requested session, `null` for a
 * continuous `/chat/:bot` view) holds the event's conversation.
 *
 * An explicit session matches only itself. A continuous view matches the
 * conversation it already shows. It moves to the active session only once that
 * session has changed files, as it did when a new turn re-anchored it. Until
 * then a `/new` keeps the previous conversation's pending files.
 */
export function eventTargetsConversation(
  keySessionId: string | null,
  cached: ConversationChangedFilesResult | undefined,
  event: ChangedFilesChangedEvent,
): boolean {
  if (keySessionId) return keySessionId === event.session_id;
  if (cached?.sessionId === event.session_id) return true;
  return event.active && !!event.summary.turn_ids.length;
}

const entryKey = (file: ChangedFileEntry) => `${file.turn_id}\u0000${file.repo_key}\u0000${file.path}`;

/** A history cut to its newest entries keeps the older ones this window holds. */
function withHistory(
  next: ConversationChangedFilesSummary,
  previous: ConversationChangedFilesSummary | undefined,
  sameConversation: boolean,
): ConversationChangedFilesSummary {
  const { history_truncated: truncated, ...rest } = next as ConversationChangedFilesSummary & { history_truncated?: boolean };
  if (!truncated || !sameConversation || !previous?.history_files) return rest;
  const fresh = rest.history_files ?? [];
  const known = new Set(fresh.map(entryKey));
  return { ...rest, history_files: [...previous.history_files.filter((file) => !known.has(entryKey(file))), ...fresh] };
}

/**
 * The cache after an event. Ordering is per
 * cache key (codex B3): an older frame never replaces newer data, even when it
 * names another session of a continuous view.
 */
export function applyChangedFilesChanged(
  current: ConversationChangedFilesResult | undefined,
  event: ChangedFilesChangedEvent,
): ConversationChangedFilesResult {
  if (current && typeof current.asOf === "number" && event.at < current.asOf) return current;
  const same = current?.sessionId === event.session_id;
  return {
    sessionId: event.session_id,
    summary: withHistory(event.summary, current?.summary, same),
    otherSummary: withHistory(event.other_summary, current?.otherSummary, same),
    asOf: event.at,
  };
}

/**
 * The cache after a completed read: never older than data already in the key,
 * whichever session either names (codex B3: a slow read of the old session
 * must not move a continuous view back after the new session's frame).
 */
export function keepNewerChangedFiles(
  fetched: ConversationChangedFilesResult,
  cached: ConversationChangedFilesResult | undefined,
): ConversationChangedFilesResult {
  if (cached && typeof cached.asOf === "number" && typeof fetched.asOf === "number"
    && cached.asOf > fetched.asOf) return cached;
  return fetched;
}
