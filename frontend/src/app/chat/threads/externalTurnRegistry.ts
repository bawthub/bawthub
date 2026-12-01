"use client";

/**
 * TASK-709: app-level registry of in-flight externally initiated turns,
 * keyed by (bot_id, session_id).
 *
 * "Externally initiated" = the turn was NOT started by the local HTTP
 * `/api/chat` stream on this browser. Producers include:
 *   - another browser (the user on a phone while a bot works on their desktop);
 *   - inter-agent `bots_send_message` delegation;
 *   - CLI / scheduled dispatch;
 *   - resumed background agent work after this window opens.
 *
 * The chat store (`useChatStore`) is scoped per BOT, not per session. It
 * has no notion of "there is a live turn on thread X even though I don't
 * currently display X." Two UI needs live here instead:
 *
 *   1. Thread badges — the thread switcher, the bot rail, or a future
 *      cross-bot dashboard show an activity/unread dot on the specific
 *      thread(s) where an external turn is running or recently landed.
 *   2. Thread-switch adoption (Phase 3) — when the user opens a thread
 *      that has an in-flight external turn, the registry's `startedAt`
 *      and canonical ids let the chat pane project the live bubble +
 *      assistant partial from where it stands, without waiting for a
 *      history reload to synthesize it.
 *
 * Kept separate from `useChatStore` so per-bot chat logic is unaffected
 * for continuous-view rendering; separate from `useThreadStore` so that
 * store stays a pure metadata cache (list of sessions, titles, sort
 * order) — external-turn liveness is a different concern.
 *
 * State is transient: an entry is added on `turn_start` and removed on
 * `turn_complete`. A missed `turn_complete` (SSE drop) is cleaned by the
 * same reconnect/reconcile mechanism that clears `activeTurnsByBot`
 * (`useActiveTurnsReconcile` will be extended to check the display thread
 * against `/api/chat/active-bots`).
 */

import { create } from "zustand";

// ---- Types ----------------------------------------------------------------

/** One in-flight external turn. Metadata comes verbatim from `turn_start`. */
export interface ExternalTurn {
  botId: string;
  sessionId: string;
  turnId: string;
  triggerMessageId: string | null;
  assistantMessageId: string | null;
  /** Epoch seconds from the emit; falls back to Date.now()/1000 on absence. */
  startedAt: number;
}

/** Compact key used by every map. Symmetric with `useThreadStore`'s
 *  `threadScopeKey` (which is `bot::user`) — but here we scope on session
 *  because turn liveness is a per-thread property. */
export function externalTurnKey(botId: string, sessionId: string): string {
  return `${botId}::${sessionId}`;
}

interface ExternalTurnStore {
  /** Active turns per (bot, session) key. */
  turnsByThread: Record<string, ExternalTurn[]>;
  /** Unread completed-external-turn counter per (bot, session) key. Bumped
   *  ONLY on `status === "completed"` — cancelled/timed-out/error turns
   *  are not "news the user missed," so they must not badge as unread
   *  (deliberate; F7). Cleared when the user opens that thread. Drives
   *  the badge on the thread switcher / bot rail. */
  unreadByThread: Record<string, number>;

  registerExternalTurn: (turn: ExternalTurn) => void;
  completeExternalTurn: (
    botId: string,
    sessionId: string,
    turnId: string,
    opts?: { bumpUnread?: boolean },
  ) => void;
  clearThreadUnread: (botId: string, sessionId: string) => void;

  hasActiveExternalTurns: (botId: string, sessionId: string) => boolean;
  getExternalTurns: (botId: string, sessionId: string) => ExternalTurn[];
  getThreadUnread: (botId: string, sessionId: string) => number;
}

export const useExternalTurnRegistry = create<ExternalTurnStore>((set, get) => ({
  turnsByThread: {},
  unreadByThread: {},

  registerExternalTurn: (turn) => {
    const key = externalTurnKey(turn.botId, turn.sessionId);
    set((s) => {
      const existing = s.turnsByThread[key] ?? [];
      // Idempotent on turnId: an SSE reconnect that replays turn_start
      // for a still-live turn must not double-count. Refresh the
      // metadata (activity ts, canonical ids the server may have
      // enriched) but keep the entry stable.
      const next = existing.some((t) => t.turnId === turn.turnId)
        ? existing.map((t) => (t.turnId === turn.turnId ? { ...t, ...turn } : t))
        : [...existing, turn];
      return {
        turnsByThread: { ...s.turnsByThread, [key]: next },
      };
    });
  },

  completeExternalTurn: (botId, sessionId, turnId, opts) => {
    const key = externalTurnKey(botId, sessionId);
    set((s) => {
      const existing = s.turnsByThread[key];
      const nextList = existing ? existing.filter((t) => t.turnId !== turnId) : [];
      const nextTurns = { ...s.turnsByThread };
      // Drop the key when the list empties — a Zustand selector on
      // `hasActiveExternalTurns` should not see a stale empty array.
      if (nextList.length === 0) delete nextTurns[key];
      else nextTurns[key] = nextList;

      let nextUnread = s.unreadByThread;
      if (opts?.bumpUnread) {
        const prior = nextUnread[key] ?? 0;
        nextUnread = { ...nextUnread, [key]: prior + 1 };
      }
      return { turnsByThread: nextTurns, unreadByThread: nextUnread };
    });
  },

  clearThreadUnread: (botId, sessionId) => {
    const key = externalTurnKey(botId, sessionId);
    set((s) => {
      if (!(key in s.unreadByThread)) return s;
      const nextUnread = { ...s.unreadByThread };
      delete nextUnread[key];
      return { unreadByThread: nextUnread };
    });
  },

  hasActiveExternalTurns: (botId, sessionId) => {
    const list = get().turnsByThread[externalTurnKey(botId, sessionId)];
    return Array.isArray(list) && list.length > 0;
  },

  getExternalTurns: (botId, sessionId) =>
    get().turnsByThread[externalTurnKey(botId, sessionId)] ?? [],

  getThreadUnread: (botId, sessionId) =>
    get().unreadByThread[externalTurnKey(botId, sessionId)] ?? 0,
}));

/** Test-only: reset store between test cases. */
export function __resetExternalTurnRegistryForTests(): void {
  useExternalTurnRegistry.setState({ turnsByThread: {}, unreadByThread: {} });
}
