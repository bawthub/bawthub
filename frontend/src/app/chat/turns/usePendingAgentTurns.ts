/**
 * Agent multi-message: per-bot pending turn tracking.
 *
 * Owns the ref-based Map (botId → (turnId → userMsgId)) plus the
 * subscription plumbing that lets render code read it safely.  Since ref
 * mutations don't trigger React re-renders, EVERY mutation site must call
 * `bumpPendingTurns()` after `.set()` / `.delete()` / `.clear()` — that's
 * what notifies the useSyncExternalStore subscribers.
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 3).
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useChatStore } from "../useChatStore";
import type { TurnStartEvent } from "../unifiedEventTypes";
import { useStartingOrdinaryTurns } from "./startingQueuedTurns";

// Stable empty Map shared across getSnapshot / getServerSnapshot calls so
// useSyncExternalStore never sees a new reference for "no pending turns".
// React 19 warns "getServerSnapshot should be cached to avoid an infinite
// loop" when this isn't kept identity-stable.
const EMPTY_PENDING_TURNS: Map<string, string> = new Map();

export interface PendingAgentTurnsApi {
  /** Convenience accessor for a bot's pending turns map (creates if absent).
   *  Only safe to call from effects / event handlers — the underlying value is
   *  a ref, so reads from render won't see updates (react-hooks/refs).
   *  Use `selectedBotPendingTurns` for render-time reads. */
  getPendingTurns: (botId: string) => Map<string, string>;
  /** Notify subscribers after any mutation of a pending-turns map. */
  bumpPendingTurns: () => void;
  /** Subscribe to pending-turn changes (useSyncExternalStore-compatible). */
  subscribePendingTurns: (cb: () => void) => () => void;
  /** Delete one turn from tracking (deliberately keeps turnToMessageId — see body). */
  deletePendingTurn: (botId: string, turnId: string) => void;
  /** Clear all turns for a bot AND reset the store's turn→message mappings. */
  clearPendingTurns: (botId: string) => void;
  /** Render-safe identity-stable snapshot of the selected bot's pending turns. */
  selectedBotPendingTurns: Map<string, string>;
}

export function usePendingAgentTurns(selectedBot: string): PendingAgentTurnsApi {
  // Outer map: botId → (turnId → userMsgId)
  const pendingAgentTurnsByBotRef = useRef<Map<string, Map<string, string>>>(new Map());
  // External subscribers (mostly ChatUI's JSX) listen via useSyncExternalStore;
  // every mutation site calls bumpPendingTurns() which notifies them.
  const pendingTurnsListenersRef = useRef<Set<() => void>>(new Set());
  const bumpPendingTurns = useCallback(() => {
    for (const cb of pendingTurnsListenersRef.current) cb();
  }, []);
  const subscribePendingTurns = useCallback((cb: () => void) => {
    pendingTurnsListenersRef.current.add(cb);
    return () => { pendingTurnsListenersRef.current.delete(cb); };
  }, []);
  const getPendingTurns = useCallback((botId: string): Map<string, string> => {
    let m = pendingAgentTurnsByBotRef.current.get(botId);
    if (!m) { m = new Map(); pendingAgentTurnsByBotRef.current.set(botId, m); }
    return m;
  }, []);
  // Only projected (matching-thread) starts are dispatched by handleTurnStart.
  // Approval continuations arrive over unified SSE, not ChatStreamContext.
  useEffect(() => {
    const onStart = (event: Event) => {
      const start = (event as CustomEvent<TurnStartEvent>).detail;
      if (start.bot_id !== selectedBot || !start.trigger_message_id) return;
      // The pending turn below takes over the typing bubble (TASK-2126).
      useStartingOrdinaryTurns.getState().end(start.trigger_message_id);
      const pending = getPendingTurns(start.bot_id);
      if (pending.get(start.turn_id) === start.trigger_message_id) return;
      pending.set(start.turn_id, start.trigger_message_id);
      bumpPendingTurns();
    };
    window.addEventListener("app:turn-start", onStart);
    return () => window.removeEventListener("app:turn-start", onStart);
  }, [selectedBot, getPendingTurns, bumpPendingTurns]);

  /** Render-safe snapshot of the selected bot's pending turns. Uses
   *  useSyncExternalStore so React reads the ref through the official escape
   *  hatch (react-hooks/refs allows this; manual ref access in render does not). */
  const selectedBotPendingTurnsRef = useRef<Map<string, string>>(EMPTY_PENDING_TURNS);
  const selectedBotPendingTurns = useSyncExternalStore(
    subscribePendingTurns,
    () => {
      const m = pendingAgentTurnsByBotRef.current.get(selectedBot);
      // Return a snapshot only if the contents changed — referential identity
      // matters for React's render-skip optimisation.
      const cached = selectedBotPendingTurnsRef.current;
      if (m) {
        if (cached.size === m.size) {
          let identical = true;
          for (const [k, v] of m) {
            if (cached.get(k) !== v) { identical = false; break; }
          }
          if (identical) return cached;
        }
        const snapshot = new Map(m);
        selectedBotPendingTurnsRef.current = snapshot;
        return snapshot;
      }
      if (cached === EMPTY_PENDING_TURNS) return cached;
      selectedBotPendingTurnsRef.current = EMPTY_PENDING_TURNS;
      return EMPTY_PENDING_TURNS;
    },
    // Server / SSR snapshot must return a stable reference each call, otherwise
    // React 19 warns "getServerSnapshot should be cached to avoid an infinite
    // loop". Module-scope empty Map gives us that.
    () => EMPTY_PENDING_TURNS,
  );
  /**
   * Mirror delete/clear on the per-bot pending-turn map into the Zustand
   * store so `useUnifiedEventStream` can route SSE tool events to the right
   * user-message bucket — even after the HTTP stream closes and the
   * activeStreamMessageId/lastStreamUserMsgId have been cleared.
   */
  const deletePendingTurn = useCallback((botId: string, turnId: string) => {
    getPendingTurns(botId).delete(turnId);
    // NOTE: deliberately do NOT clear turnToMessageId here. A tool event
    // can arrive without a trigger_message_id field, so late events that arrive AFTER
    // turn_complete depend on the cached turn_id → user-msg-id mapping
    // to land in the correct bucket. Clearing it here is what made those
    // late events orphan to raw turn_id and then "pop up" under the next
    // message via reKeyOrphanedActivity.
  }, [getPendingTurns]);
  const clearPendingTurns = useCallback((botId: string) => {
    getPendingTurns(botId).clear();
    useChatStore.getState().resetTurnMessageMappings(botId, {});
  }, [getPendingTurns]);

  return {
    getPendingTurns,
    bumpPendingTurns,
    subscribePendingTurns,
    deletePendingTurn,
    clearPendingTurns,
    selectedBotPendingTurns,
  };
}
