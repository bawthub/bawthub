"use client";

/**
 * Stable stream ACTIONS, split from the per-flush `ChatStreamContext` value.
 *
 * `ChatStreamContext` changes identity on every rAF content flush (~60 Hz
 * while a bot streams). A consumer that only starts/cancels/clears streams,
 * or reads them at event time, must not subscribe to that churn — it would
 * re-render on every token and hand fresh callbacks to its memoized children
 * (TASK-1339: the global bot rail and the chat composer did exactly that).
 *
 * Every function here keeps one identity for the provider's lifetime.
 * `getStreamsForBot` reads the latest COMMITTED streams, the same snapshot a
 * callback closed over the latest render would see, so it is for event
 * handlers and effects. Code that renders from stream state keeps using
 * `useChatStream()` and re-renders when that state changes.
 */
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef } from "react";
import type { ActiveStream, ChatStreamContextValue } from "./streamTypes";

export type ChatStreamActions = Pick<
  ChatStreamContextValue,
  "getStreamsForBot" | "startStream" | "cancelStream" | "clearStream"
>;

export const ChatStreamActionsContext = createContext<ChatStreamActions | null>(null);

export function useChatStreamActions(): ChatStreamActions {
  const ctx = useContext(ChatStreamActionsContext);
  if (!ctx) throw new Error("useChatStreamActions must be used within ChatStreamProvider");
  return ctx;
}

/** Provider-side: build the stable actions object from the provider's own
 *  (already stable) callbacks plus a committed-streams mirror. */
export function useStableChatStreamActions(
  streams: Record<string, ActiveStream>,
  startStream: ChatStreamActions["startStream"],
  cancelStream: ChatStreamActions["cancelStream"],
  clearStream: ChatStreamActions["clearStream"],
): ChatStreamActions {
  const committedStreams = useRef(streams);
  useLayoutEffect(() => { committedStreams.current = streams; }, [streams]);
  const getStreamsForBot = useCallback(
    (botId: string) => Object.values(committedStreams.current).filter((s) => s.botId === botId),
    [],
  );
  return useMemo(
    () => ({ getStreamsForBot, startStream, cancelStream, clearStream }),
    [getStreamsForBot, startStream, cancelStream, clearStream],
  );
}
