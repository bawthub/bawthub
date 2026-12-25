"use client";

/**
 * Thread (conversation session) metadata store — TASK-254 (M2a).
 *
 * Sessions are an OPTIONAL LENS over the continuous per-bot chat stream —
 * NOT a partition of it. The design contract (2026-07-21):
 *
 *   - No thread selected (`/chat/<bot>`) → continuous history, identical to
 *     pre-threads behavior. This is the default and the URL source of truth.
 *   - Thread selected (`/chat/<bot>/<uuid>`) → history + sends scope to that
 *     thread via explicit `session_id` (TASK-251 request path).
 *
 * This store holds thread METADATA only (the switcher list). Messages stay
 * in useChatStore keyed per bot; scoping happens at load/send time via the
 * selected thread id read from the URL (see useSelectedThread).
 *
 * API: `/api/chat/sessions*` proxies straight to llm-bawt `/v1/sessions*`
 * through the generic catch-all proxy (no dedicated Hono routes needed).
 */

import { create } from "zustand";
import { notifyTimelineWrite } from "../timeline/timelineEvents";
import { onAppResync } from "../stream/appResync";
import { enterPrivateThread } from "./privateTab";
import { parseInitiator, sessionLabel, type SessionInitiator } from "./sessionLabel";

// ---- Types ----------------------------------------------------------------

export type ThreadStatus = "active" | "archived" | "deleted";

export interface ThreadMeta {
  id: string;
  botId: string;
  /** Display label: given name, else first line of the first message, else date. */
  title: string;
  /** "user"/"automation" = a given name; "auto" = legacy stored copy (ignored). */
  titleSource: "user" | "automation" | "auto" | "default";
  /** Full first eligible user message (TASK-2061); never cut. */
  firstMessageText: string | null;
  initiatedBy: SessionInitiator | null;
  status: ThreadStatus;
  /** ISO timestamps from the sessions API. */
  startedAt: string;
  endedAt: string | null;
  archivedAt: string | null;
  firstMessageAt: string | null;
  lastActivityAt: string;
  messageCount: number;
  turnCount: number;
  firstUserMessage: string | null;
  lastUserMessage: string | null;
  summary: string | null;
  model: string | null;
  forkedFrom: { sessionId: string; atMessageId?: string | null } | null;
  /** TASK-3002: messages in this session are never saved. */
  private?: boolean;
  /** TASK-3323: the card this session was made for (a card session), else null. */
  taskRef?: string | null;
}

interface RawSession {
  id: string;
  bot_id: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  archived_at: string | null;
  first_message_at?: string | null;
  last_activity_at?: string | null;
  message_count?: number | null;
  turn_count?: number | null;
  first_user_message?: string | null;
  last_user_message?: string | null;
  summary?: string | null;
  first_message_text?: string | null;
  initiated_by?: unknown;
  session_metadata?: {
    title?: string | null;
    private?: boolean | null;
    title_source?: string | null;
    origin?: string | null;
    task_ref?: string | null;
    agent_session_key_models?: Record<string, string | null> | null;
    forked_from?: {
      session_id?: string | null;
      at_message_id?: string | null;
    } | null;
  } | null;
}


export function normalizeThread(raw: RawSession): ThreadMeta {
  const meta = raw.session_metadata ?? {};
  const source = meta.title_source;
  const firstMessageText = typeof raw.first_message_text === "string" ? raw.first_message_text : null;
  const initiatedBy = parseInitiator(raw.initiated_by);
  const forked = meta.forked_from;
  const model = Object.values(meta.agent_session_key_models ?? {}).find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  return {
    id: raw.id,
    botId: raw.bot_id,
    title: sessionLabel({
      title: meta.title, titleSource: source, firstMessageText, initiatedBy, startedAt: raw.started_at,
    }),
    titleSource:
      source === "user" || source === "automation" || source === "auto" ? source : "default",
    firstMessageText,
    initiatedBy,
    status:
      raw.status === "archived" || raw.status === "deleted"
        ? raw.status
        : "active",
    startedAt: raw.started_at,
    endedAt: raw.ended_at ?? null,
    archivedAt: raw.archived_at ?? null,
    firstMessageAt: raw.first_message_at ?? null,
    lastActivityAt: raw.last_activity_at ?? raw.ended_at ?? raw.started_at,
    messageCount: Number.isFinite(raw.message_count) ? Number(raw.message_count) : 0,
    turnCount: Number.isFinite(raw.turn_count) ? Number(raw.turn_count) : 0,
    firstUserMessage: raw.first_user_message?.trim() || null,
    lastUserMessage: raw.last_user_message?.trim() || null,
    summary: raw.summary?.trim() || null,
    model: model?.trim() || null,
    forkedFrom: forked?.session_id
      ? { sessionId: forked.session_id, atMessageId: forked.at_message_id }
      : null,
    private: meta.private === true,
    taskRef: meta.origin === "task" && typeof meta.task_ref === "string" && meta.task_ref.trim()
      ? meta.task_ref.trim().toUpperCase()
      : null,
  };
}

/** Newest-first by actual message activity. */
function threadSortKey(t: ThreadMeta): number {
  const ts = Date.parse(t.lastActivityAt);
  return Number.isNaN(ts) ? 0 : ts;
}

function sortThreads(threads: ThreadMeta[]): ThreadMeta[] {
  return [...threads].sort((a, b) => {
    // Active thread always first, then newest activity.
    if (a.status === "active" && b.status !== "active") return -1;
    if (b.status === "active" && a.status !== "active") return 1;
    return threadSortKey(b) - threadSortKey(a);
  });
}

// ---- Store ----------------------------------------------------------------

/**
 * Cache key for a (bot, user) scope. Sessions are user-scoped server-side,
 * so caching by bot alone let a user-switch serve user A's list to user B
 * (or a loading guard for A suppress B's refresh) — Gavel finding, TASK-257.
 * All state maps below are keyed by this.
 */
export function threadScopeKey(botId: string, userId: string | null): string {
  return `${botId}::${userId ?? ""}`;
}

interface ThreadStore {
  /** Sorted thread lists per (bot, user) scope — see threadScopeKey. */
  threadsByBot: Record<string, ThreadMeta[]>;
  /** True once a scope's list has been fetched at least once this app life. */
  loadedBots: Record<string, boolean>;
  loadingBots: Record<string, boolean>;

  getThread: (botId: string, userId: string | null, threadId: string) => ThreadMeta | null;

  /** Apply a `session_updated` stream event (TASK-3174): a full list row
   *  replaces the thread, a partial row (title only, or status "deleted")
   *  patches the one held. No-op for a scope that isn't loaded. */
  applySessionUpdate: (botId: string, userId: string | null, raw: Partial<RawSession> & { id: string }) => void;

  /** Fetch a bot's thread list once per page session (TASK-3174). Includes
   *  archived; deleted threads are excluded by the API default. No-op while
   *  loading, and once loaded unless `force` (a known server-side change,
   *  explicit user action, or app resync). */
  hydrateThreads: (botId: string, userId: string | null, opts?: { force?: boolean }) => Promise<void>;

  /** Whether the server has the thread as private; one that is gone is not.
   *  Throws when it can't say. */
  fetchPrivate: (botId: string, userId: string | null, threadId: string) => Promise<boolean>;

  /** Create a fresh active thread (rotates the current active one server-side).
   *  Returns the new thread, or null on failure. */
  createThread: (
    botId: string,
    userId: string | null,
    title?: string,
  ) => Promise<ThreadMeta | null>;

  /** TASK-3002: mint a private session (never active, never saved) and
   *  add it to the list. Returns it, or null on failure. */
  createPrivateThread: (botId: string, userId: string | null) => Promise<ThreadMeta | null>;

  renameThread: (
    botId: string,
    userId: string | null,
    threadId: string,
    title: string,
  ) => Promise<boolean>;
  archiveThread: (botId: string, userId: string | null, threadId: string) => Promise<boolean>;
  deleteThread: (botId: string, userId: string | null, threadId: string) => Promise<boolean>;
}

/** PATCH/DELETE on /v1/sessions are bot+user-scoped via QUERY params —
 *  omitting them scopes the ownership check to the service default bot and
 *   404s every other bot's threads. */
function sessionScopeQuery(botId: string, userId: string | null): string {
  const params = new URLSearchParams({ bot_id: botId });
  if (userId) params.set("user", userId);
  return params.toString();
}

async function patchSession(
  botId: string,
  userId: string | null,
  threadId: string,
  body: Record<string, unknown>,
): Promise<RawSession | null> {
  try {
    const res = await fetch(
      `/api/chat/sessions/${encodeURIComponent(threadId)}?${sessionScopeQuery(botId, userId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) return null;
    return (await res.json()) as RawSession;
  } catch {
    return null;
  }
}

export const useThreadStore = create<ThreadStore>((set, get) => ({
  threadsByBot: {},
  loadedBots: {},
  loadingBots: {},

  getThread: (botId, userId, threadId) =>
    get().threadsByBot[threadScopeKey(botId, userId)]?.find((t) => t.id === threadId) ?? null,

  applySessionUpdate: (botId, userId, raw) => {
    const key = threadScopeKey(botId, userId);
    const list = get().threadsByBot[key];
    if (!list || !raw?.id) return;
    let next: ThreadMeta[];
    if (raw.status === "deleted") {
      next = list.filter((t) => t.id !== raw.id);
    } else if (typeof raw.started_at === "string" && typeof raw.bot_id === "string") {
      next = [normalizeThread(raw as RawSession), ...list.filter((t) => t.id !== raw.id)];
    } else {
      const held = list.find((t) => t.id === raw.id);
      const meta = raw.session_metadata;
      if (!held || !meta || typeof meta.title !== "string") return;
      const source = meta.title_source;
      next = list.map((t) => t.id !== raw.id ? t : {
        ...t,
        title: sessionLabel({
          title: meta.title, titleSource: source, firstMessageText: t.firstMessageText,
          initiatedBy: t.initiatedBy, startedAt: t.startedAt,
        }),
        titleSource: source === "user" || source === "automation" || source === "auto" ? source : "default",
      });
    }
    set((s) => ({ threadsByBot: { ...s.threadsByBot, [key]: sortThreads(next) } }));
  },

  hydrateThreads: async (botId, userId, opts) => {
    const key = threadScopeKey(botId, userId);
    if (!botId || get().loadingBots[key]) return;
    if (get().loadedBots[key] && !opts?.force) return;
    set((s) => ({ loadingBots: { ...s.loadingBots, [key]: true } }));
    try {
      const params = new URLSearchParams({ bot_id: botId, limit: "200" });
      if (userId) params.set("user", userId);
      const res = await fetch(`/api/chat/sessions?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const payload = (await res.json()) as { sessions?: RawSession[] };
      const threads = sortThreads(
        (payload.sessions ?? []).map(normalizeThread).filter((t) => t.status !== "deleted"),
      );
      set((s) => ({
        threadsByBot: { ...s.threadsByBot, [key]: threads },
        loadedBots: { ...s.loadedBots, [key]: true },
      }));
    } catch {
      // Network failure: keep whatever list we had; loadedBots stays false so
      // the next focus retries.
    } finally {
      set((s) => ({ loadingBots: { ...s.loadingBots, [key]: false } }));
    }
  },

  fetchPrivate: async (botId, userId, threadId) => {
    const res = await fetch(
      `/api/chat/sessions/${encodeURIComponent(threadId)}?${sessionScopeQuery(botId, userId)}`,
      { cache: "no-store" },
    );
    if (res.status === 404 || res.status === 410) return false;
    if (!res.ok) throw new Error(`Session lookup failed (${res.status})`);
    return normalizeThread((await res.json()) as RawSession).private === true;
  },

  createThread: async (botId, userId, title) => {
    try {
      const res = await fetch(`/api/chat/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bot_id: botId,
          ...(userId ? { user_id: userId } : {}),
          ...(title ? { title } : {}),
        }),
      });
      if (!res.ok) return null;
      const raw = (await res.json()) as RawSession;
      const thread = normalizeThread(raw);
      // Server rotation archived the previous active thread — refresh the
      // whole list rather than hand-patching two rows.
      void get().hydrateThreads(botId, userId, { force: true });
      notifyTimelineWrite(botId, userId);
      return thread;
    } catch {
      return null;
    }
  },

  createPrivateThread: async (botId, userId) => {
    try {
      const res = await fetch(`/api/chat/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bot_id: botId, ...(userId ? { user_id: userId } : {}), private: true }),
      });
      if (!res.ok) return null;
      const raw = (await res.json()) as { session_id?: string };
      if (!raw.session_id) return null;
      enterPrivateThread(raw.session_id);
      const now = new Date().toISOString();
      const thread: ThreadMeta = {
        ...normalizeThread({ id: raw.session_id, bot_id: botId, status: "archived", started_at: now, ended_at: null, archived_at: null }),
        title: "Private conversation",
        private: true,
      };
      const key = threadScopeKey(botId, userId);
      set((s) => ({
        threadsByBot: {
          ...s.threadsByBot,
          [key]: sortThreads([thread, ...(s.threadsByBot[key] ?? []).filter((t) => t.id !== thread.id)]),
        },
      }));
      return thread;
    } catch {
      return null;
    }
  },

  renameThread: async (botId, userId, threadId, title) => {
    const trimmed = title.trim();
    if (!trimmed) return false;
    const updated = await patchSession(botId, userId, threadId, { title: trimmed });
    if (!updated) return false;
    const key = threadScopeKey(botId, userId);
    set((s) => ({
      threadsByBot: {
        ...s.threadsByBot,
        [key]: (s.threadsByBot[key] ?? []).map((t) =>
          t.id === threadId ? { ...t, title: trimmed, titleSource: "user" as const } : t,
        ),
      },
    }));
    notifyTimelineWrite(botId, userId);
    return true;
  },

  archiveThread: async (botId, userId, threadId) => {
    const updated = await patchSession(botId, userId, threadId, { status: "archived" });
    if (!updated) return false;
    const key = threadScopeKey(botId, userId);
    set((s) => ({
      threadsByBot: {
        ...s.threadsByBot,
        [key]: sortThreads(
          (s.threadsByBot[key] ?? []).map((t) =>
            t.id === threadId ? { ...t, status: "archived" as const } : t,
          ),
        ),
      },
    }));
    notifyTimelineWrite(botId, userId);
    return true;
  },

  deleteThread: async (botId, userId, threadId) => {
    try {
      const res = await fetch(
        `/api/chat/sessions/${encodeURIComponent(threadId)}?${sessionScopeQuery(botId, userId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) return false;
    } catch {
      return false;
    }
    const key = threadScopeKey(botId, userId);
    set((s) => ({
      threadsByBot: {
        ...s.threadsByBot,
        [key]: (s.threadsByBot[key] ?? []).filter((t) => t.id !== threadId),
      },
    }));
    notifyTimelineWrite(botId, userId);
    return true;
  },
}));

// TASK-3174: after a reconnect or wake the stream may have missed thread
// events, so loaded lists go stale. Each reloads the next time a chat asks
// for it, rather than refetching every bot's list at once.
onAppResync(() => useThreadStore.setState({ loadedBots: {} }));
