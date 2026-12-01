"use client";

import { useEffect, useMemo, useRef } from "react";
import { useChatStore, type Message } from "../useChatStore";
import { fetchTurnLogsWithFallback, isPendingTurn, terminalTurnStatus } from "../turnLogs";
import { handleTurnComplete } from "../useUnifiedEventStream";
import { chatTrace } from "../chatDebug";
import { onAppResync } from "./appResync";

/**
 * Resume-watch FSM for the chat UI.
 *
 * The hook consolidates the four refs that the original `ChatUI.tsx`
 * scattered across eleven sites — `resumePollRef` (now the watch handle),
 * `resumePollBotRef` (which bot the poll is for), `resumePollTurnIdsRef`
 * (the exact turn IDs being watched) and `resumeTurnIdRef` (single-turn
 * resume marker used for non-agent bots after a page refresh) — into
 * a single controller object.
 *
 * Extracted from `ChatUI.tsx` (TASK-232).  See task notes for the
 * mapping between the original ref-touch sites and the methods below.
 *
 * Behavior preserved verbatim from the original:
 *
 *   - `start()` is a no-op when a poll is already running for a
 *     DIFFERENT bot (logs SKIPPED).  When the running poll is for
 *     the same bot, it restarts.  When no poll is running, it kicks
 *     off a fresh one.
 *
 *   - No timer (TASK-1184). A started watch reads turn logs once at once
 *     and again on every app:resync; the live turn_complete retires its
 *     targets through `clearResumeTurnIdIfMatches`.
 *
 *   - Explicit terminal records pass through the authoritative completion
 *     handler with their actual status. Cancelling/missing rows remain watched;
 *     the poll stops only after every tracked turn is confirmed terminal.
 */

export interface UseResumeControllerArgs {
  /** Read-only accessor for "is the selected bot an agent". */
  getIsAgentBot: () => boolean;
  /** Live per-bot pending-turn map.  Returns the same shared mutable
   *  Map that ChatUI's `getPendingTurns(bot)` returns. */
  getPendingTurnsForBot: (bot: string) => Map<string, string>;
  /** Imperative tool-activity refresh — same callback ChatUI uses. */
  fetchToolActivity: (
    historyMessages: Message[],
    includeUserFilter: boolean,
    incremental: boolean,
    extraMessageIds: string[],
  ) => Promise<void> | void;
}

export interface ResumeController {
  /** Start (or restart same-bot) the poll for `bot`.  Skips if a poll
   *  is currently running for a different bot.  `additionalTurnIds`
   *  are merged into the tracked set alongside any pending agent turns
   *  AND the single-turn resume marker (if set). */
  start: (args: {
    bot: string;
    user: string | null;
    additionalTurnIds?: Iterable<string>;
  }) => void;

  /** Unconditional stop — clears interval + bot/turn refs. */
  stop: () => void;

  /** Stop only if the running poll is for `bot`, OR if no bot is
   *  recorded (a stale poll from before bot-state was tracked). */
  stopIfPollingForBot: (bot: string) => void;

  /** True if a poll is currently running for a bot OTHER than `bot`. */
  isPollingForOther: (bot: string) => boolean;

  /** Single-turn resume marker (non-agent bots after refresh). */
  setResumeTurnId: (id: string | null) => void;
  getResumeTurnId: () => string | null;
  /** If the current resume turn id equals `turnId`, clear it. */
  clearResumeTurnIdIfMatches: (turnId: string) => void;
}

export function useResumeController(
  args: UseResumeControllerArgs,
): ResumeController {
  // ---- Internal refs (the four originals consolidated here) ----
  /** Unsubscribe for the active resume watch's app:resync listener (set
   *  when we detect a pending turn after page refresh); null when idle. */
  const watchRef = useRef<(() => void) | null>(null);
  /** Which bot the current poll is for — prevents a different bot's
   *  loadRecentHistory from killing it. */
  const pollBotRef = useRef<string | null>(null);
  /** Exact turn IDs watched by the resume poll; never infer from
   *  unrelated recent pending turns. */
  const pollTurnIdsRef = useRef<Set<string>>(new Set());
  /** User id captured at start() time — survives renders. */
  const pollUserRef = useRef<string | null>(null);

  /** Tracks the turn_id of the active resume so handleTurnComplete only
   *  fires for the expected turn and ignores stale completions from
   *  cancelled turns. */
  const resumeTurnIdRef = useRef<string | null>(null);

  // ---- Stash incoming callbacks in refs so the controller object
  // identity below stays stable across renders. ----
  const getIsAgentBotRef = useRef(args.getIsAgentBot);
  const getPendingTurnsForBotRef = useRef(args.getPendingTurnsForBot);
  const fetchToolActivityRef = useRef(args.fetchToolActivity);
  useEffect(() => {
    getIsAgentBotRef.current = args.getIsAgentBot;
    getPendingTurnsForBotRef.current = args.getPendingTurnsForBot;
    fetchToolActivityRef.current = args.fetchToolActivity;
  }, [args.getIsAgentBot, args.getPendingTurnsForBot, args.fetchToolActivity]);

  // ---- Cleanup on unmount. ---------------------------------------
  useEffect(() => {
    return () => {
      watchRef.current?.();
      watchRef.current = null;
    };
  }, []);

  // ---- Public API ------------------------------------------------
  // Memoize so the controller is referentially stable across renders.
  return useMemo<ResumeController>(() => {
    const stop = () => {
      if (watchRef.current) {
        watchRef.current();
        watchRef.current = null;
      }
      pollBotRef.current = null;
      pollTurnIdsRef.current = new Set();
    };

    const stopIfPollingForBot = (bot: string) => {
      if (
        watchRef.current &&
        (!pollBotRef.current || pollBotRef.current === bot)
      ) {
        watchRef.current();
        watchRef.current = null;
        pollBotRef.current = null;
      }
    };

    const isPollingForOther = (bot: string): boolean => {
      return Boolean(
        watchRef.current &&
          pollBotRef.current &&
          pollBotRef.current !== bot,
      );
    };

    const setResumeTurnId = (id: string | null) => {
      resumeTurnIdRef.current = id;
    };

    const getResumeTurnId = (): string | null => resumeTurnIdRef.current;

    const clearResumeTurnIdIfMatches = (turnId: string) => {
      if (resumeTurnIdRef.current === turnId) {
        resumeTurnIdRef.current = null;
      }
      // Authoritative completion also retires this exact poll target, including
      // while another bot/thread is visible. Never stop a sibling's recovery.
      if (pollTurnIdsRef.current.delete(turnId) && pollTurnIdsRef.current.size === 0) stop();
    };

    const start = ({
      bot,
      user,
      additionalTurnIds,
    }: {
      bot: string;
      user: string | null;
      additionalTurnIds?: Iterable<string>;
    }) => {
      // Mirror original: if a poll is running for the SAME bot, kill it
      // first (we're about to restart it).  If for a DIFFERENT bot,
      // skip (we don't stomp another bot's poll).  Otherwise fresh.
      if (watchRef.current && pollBotRef.current === bot) {
        watchRef.current();
        watchRef.current = null;
      }
      if (
        watchRef.current &&
        pollBotRef.current &&
        pollBotRef.current !== bot
      ) {
        chatTrace(
          "[ChatUI] Resume poll: SKIPPED for",
          bot,
          "— poll already running for",
          pollBotRef.current,
        );
        return;
      }

      // Build the tracked turn-id set: caller-supplied + single-turn
      // marker + currently pending agent turns for this bot.
      const trackedTurnIds = new Set<string>();
      if (additionalTurnIds) {
        for (const id of additionalTurnIds) trackedTurnIds.add(id);
      }
      if (resumeTurnIdRef.current) {
        trackedTurnIds.add(resumeTurnIdRef.current);
      }
      const pending = getPendingTurnsForBotRef.current(bot);
      for (const tid of pending.keys()) trackedTurnIds.add(tid);

      if (trackedTurnIds.size === 0) {
        chatTrace(
          "[ChatUI] Resume poll: SKIPPED for",
          bot,
          "— no tracked turn IDs",
        );
        return;
      }

      pollBotRef.current = bot;
      pollUserRef.current = user;
      pollTurnIdsRef.current = trackedTurnIds;
      chatTrace(
        "[ChatUI] Resume watch: STARTED for",
        bot,
        "turns:",
        Array.from(trackedTurnIds),
      );

      let inFlight = false;
      const reconcile = async () => {
        const trackedIds = pollTurnIdsRef.current;
        if (trackedIds.size === 0) {
          chatTrace("[ChatUI] Resume watch: refs cleared, stopping");
          stop();
          return;
        }
        if (inFlight) return;
        inFlight = true;
        try {
          const isAgent = getIsAgentBotRef.current();
          const turnLimit = isAgent ? "10" : "1";
          const params = new URLSearchParams({
            bot_id: bot,
            limit: turnLimit,
          });
          if (pollUserRef.current) {
            params.set("user_id", pollUserRef.current);
          }
          const res = await fetchTurnLogsWithFallback(params);
          if (!res?.ok) return;
          const data = (await res.json()) as {
            turns?: Array<{
              id?: string;
              status?: string;
              ended_at?: string | null;
              trigger_message_id?: string;
              assistant_message_id?: string;
              session_id?: string | null;
            }>;
          };
          if (pollTurnIdsRef.current !== trackedIds) return;
          const relevantTurns = (data.turns || []).filter(
            (t) => t.id && trackedIds.has(t.id),
          );
          // A newer conversation can push a watched turn out of the recent
          // window. Look up that exact ID rather than inventing completion or
          // leaving its timer alive forever after a missed SSE event.
          const foundIds = new Set(relevantTurns.map((turn) => turn.id));
          await Promise.all([...trackedIds].filter((id) => !foundIds.has(id)).map(async (id) => {
            try {
              const response = await fetch(`/api/chat/turn-logs/${encodeURIComponent(id)}`, { cache: "no-store" });
              if (!response.ok) return;
              const turn = await response.json() as (typeof relevantTurns)[number];
              if (turn.id === id) relevantTurns.push(turn);
            } catch { /* Keep the target pending when recovery is unavailable. */ }
          }));
          if (pollTurnIdsRef.current !== trackedIds) return;
          const stillPending = relevantTurns.filter(
            (t) => t.id && isPendingTurn(t),
          );
          chatTrace(
            "[ChatUI] Resume poll tick:",
            stillPending.length,
            "tracked pending of",
            trackedIds.size,
            "tracked turns;",
            (data.turns || []).length,
            "recent total",
          );

          // RESUME-CRITICAL: refresh tool activity each tick so tool
          // calls persisted to the DB during the poll window become
          // visible without waiting for turn_complete.  This is the
          // only mechanism that catches up tool events that fired
          // between the hard refresh and the SSE reconnect (or any
          // other event the consumer missed).
          if (stillPending.length > 0) {
            const triggerMsgIds = stillPending
              .map((t) => t.trigger_message_id)
              .filter((x): x is string => Boolean(x));
            const currentMessages = useChatStore
              .getState()
              .getBotState(bot).messages;
            const useFilter = useChatStore
              .getState()
              .getBotState(bot).historyUsesUserFilter;
            await fetchToolActivityRef.current(
              currentMessages,
              useFilter,
              true,
              triggerMsgIds,
            );
          }

          if (pollTurnIdsRef.current !== trackedIds) return;
          // Only an explicitly terminal record can retire its exact target.
          // Missing recent rows and "cancelling" are not successful completion.
          // Route recovery through the same store/transport cleanup as SSE.
          for (const turn of relevantTurns) {
            const status = terminalTurnStatus(turn);
            if (!turn.id || !status) continue;
            if (turn.trigger_message_id) {
              useChatStore.getState().setTurnMessageMapping(bot, turn.id, turn.trigger_message_id);
            }
            handleTurnComplete({
              _type: "turn_complete",
              turn_id: turn.id,
              bot_id: bot,
              user_id: pollUserRef.current || "",
              session_id: turn.session_id,
              assistant_message_id: turn.assistant_message_id,
              status,
              ts: turn.ended_at ? Date.parse(turn.ended_at) / 1000 : Date.now() / 1000,
            });
            trackedIds.delete(turn.id);
            if (resumeTurnIdRef.current === turn.id) resumeTurnIdRef.current = null;
          }
          if (trackedIds.size === 0) stop();
        } catch {
          // Best-effort; the next resync or the live turn_complete settles it.
        } finally {
          inFlight = false;
        }
      };

      // One read now (the page may have loaded after the hello), then one per
      // app:resync until every tracked turn is terminal (TASK-1184). The live
      // turn_complete retires targets through clearResumeTurnIdIfMatches.
      watchRef.current = onAppResync(() => void reconcile());
      queueMicrotask(() => void reconcile());
    };

    return {
      start,
      stop,
      stopIfPollingForBot,
      isPollingForOther,
      setResumeTurnId,
      getResumeTurnId,
      clearResumeTurnIdIfMatches,
    };
  }, []);
}
