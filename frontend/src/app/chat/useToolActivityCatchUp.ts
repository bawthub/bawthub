"use client";

import { useEffect, useRef } from "react";

import { onAppResync } from "./stream/appResync";

/**
 * Durability safety net for tool-activity rows on agent bots.
 *
 * Tool calls stream live over the app event stream. This hook reconciles
 * them from the persisted turn log at the two moments a gap can open:
 *   - when an agent turn becomes active for the selected bot (a send, or a
 *     pending multi-turn turn appearing), and
 *   - on every app:resync (stream connect/reconnect, wake, network return;
 *     TASK-1184) — the resume cursor replays frames a live socket missed,
 *     and this covers anything older than that cursor.
 *
 * There is no interval: data refreshes from events, never from timers.
 *
 * Extracted from `ChatUI.tsx` (TASK-232). The catchUp callback is stashed in
 * a ref so its identity churn never re-keys the effects.
 */
export interface UseToolActivityCatchUpArgs {
  /** Currently-selected bot's slug. The hook is a no-op when empty. */
  selectedBot: string;
  /** Whether the selected bot is an agent (only agents need catch-up). */
  isAgentBot: boolean;
  /** True while the HTTP stream is delivering tokens. */
  isStreaming: boolean;
  /** True while an HTTP send is in flight (pre-first-token). */
  isLoading: boolean;
  /** Number of multi-turn agent turns still pending for this bot. */
  pendingTurnsCount: number;
  /**
   * Imperative catch-up callback supplied by ChatUI.  Stashed in a ref
   * inside the hook so identity changes never re-key the effect.
   */
  catchUp: (reason: string, minGapMs?: number) => Promise<void> | void;
}

export function useToolActivityCatchUp({
  selectedBot,
  isAgentBot,
  isStreaming,
  isLoading,
  pendingTurnsCount,
  catchUp,
}: UseToolActivityCatchUpArgs): void {
  const catchUpRef = useRef(catchUp);
  useEffect(() => {
    catchUpRef.current = catchUp;
  }, [catchUp]);

  const isActive =
    !!selectedBot &&
    isAgentBot &&
    (isStreaming || isLoading || pendingTurnsCount > 0);

  useEffect(() => {
    if (!isActive) return;
    // Immediate kick — wrap in queueMicrotask so the setState calls
    // inside catchUp don't fire under react-hooks/set-state-in-effect.
    queueMicrotask(() => {
      void catchUpRef.current("active-start", 1_000);
    });
  }, [selectedBot, isActive]);

  // Resync catch-up runs whether or not a turn is active locally, as the old
  // sse-connected listener did: a turn may have finished during the gap.
  useEffect(
    () => onAppResync(() => {
      void catchUpRef.current("app-resync", 1_000);
    }),
    [],
  );
}
