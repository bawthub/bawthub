import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { ChatStreamContextValue } from "../stream/ChatStreamContext";

/** Rebase a mounted pane after a long mobile/SSE gap, deferring until its
 * browser-owned stream is finished rather than replacing an unfinished reply. */
export function useLongGapHistoryRebase({
  selectedBot, selectedUser, anchorMessageId, chatStreamRef, loadRecentHistory,
}: {
  selectedBot: string;
  selectedUser: string;
  anchorMessageId: string | null;
  chatStreamRef: RefObject<ChatStreamContextValue>;
  loadRecentHistory: (showLoading: boolean, opts: { authoritativeTail: true; signal?: AbortSignal }) => Promise<void>;
}): (botId: string) => boolean {
  const pendingBotRef = useRef<string | null>(null);
  const takeDeferred = useCallback((botId: string) => {
    if (pendingBotRef.current !== botId) return false;
    pendingBotRef.current = null;
    return true;
  }, []);

  useEffect(() => {
    const onReconcile = (event: Event) => {
      const detail = (event as CustomEvent<{ botIds: string[]; userId: string; hydrations?: Promise<void>[]; signal?: AbortSignal }>).detail;
      if (detail?.userId !== selectedUser || !detail.botIds?.includes(selectedBot)) return;
      // Do not replace an anchored window with a tail; the cache was marked
      // stale and navigation away from the anchor will fetch the new tail.
      if (anchorMessageId) return;
      pendingBotRef.current = selectedBot;
      if (chatStreamRef.current.getStreamsForBot(selectedBot).some(s => s.status === "streaming")) return;
      pendingBotRef.current = null;
      // TASK-3497: lite promotion waits for the whole load (history, resume
      // scan, tool activity), not just the first setMessages.
      const load = loadRecentHistory(false, { authoritativeTail: true, signal: detail.signal });
      detail.hydrations?.push(load);
      void load;
    };
    window.addEventListener("app:active-history-reconcile", onReconcile);
    return () => window.removeEventListener("app:active-history-reconcile", onReconcile);
  }, [selectedBot, selectedUser, anchorMessageId, chatStreamRef, loadRecentHistory]);

  return takeDeferred;
}
