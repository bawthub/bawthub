import { APP_RESYNC_EVENT } from "@/app/chat/stream/appResync";
import { useEffect } from "react";

import type { ChatStreamContextValue } from "../stream/ChatStreamContext";
import { createRestartRecoverySchedule } from "./restartRecoverySchedule";
import { hydrateActiveTurnsForDisplayedThreads } from "../useActiveTurnsReconcile";

// A server-owned approval continuation may start *after* the app's SSE
// reconnect. Its events can finish while the browser is disconnected, so a
// single reconnect fetch is not enough. Keep this bounded and cheap: only
// after a reconnect or a local approval, only for the displayed bot, and only
// while there is no browser-owned HTTP stream to disturb.

export function useRestartHistoryRecovery({
  botId,
  historyPrimed,
  chatStreamRef,
  loadRecentHistory,
}: {
  botId: string;
  historyPrimed: boolean;
  chatStreamRef: React.RefObject<ChatStreamContextValue>;
  loadRecentHistory: (showLoading?: boolean) => Promise<void>;
}): void {
  useEffect(() => {
    if (!botId || !historyPrimed) return;
    // The global reconnect pass may precede history. Only now can it match
    // active checkpoints to visible trigger messages instead of falling back
    // to the last completed turn (or a /new estimate).
    void hydrateActiveTurnsForDisplayedThreads().catch(() => {});
    const recovery = createRestartRecoverySchedule({
      reconcile: async () => {
        if (chatStreamRef.current.getStreamsForBot(botId)
          .some((stream) => stream.status === "streaming")) return;
        // Non-destructive merge: preserves live local messages and scroll lock.
        await loadRecentHistory(false);
      },
    });
    // The long-gap path does an authoritative tail replacement. Its ordinary
    // additive reconnect schedule could race and reintroduce stale local rows.
    let skipNextHello = false;
    const onLongGap = () => { skipNextHello = true; };
    const onSseConnected = () => {
      if (skipNextHello) { skipNextHello = false; return; }
      recovery.schedule();
    };
    const onApproval = (event: Event) => {
      if ((event as CustomEvent<{ botId: string }>).detail?.botId === botId) recovery.schedule();
    };
    window.addEventListener("app:sse-long-gap", onLongGap);
    window.addEventListener(APP_RESYNC_EVENT, onSseConnected);
    window.addEventListener("app:approval-resolved", onApproval);
    window.addEventListener("app:approval-required", onApproval);
    return () => {
      window.removeEventListener("app:sse-long-gap", onLongGap);
      window.removeEventListener(APP_RESYNC_EVENT, onSseConnected);
      window.removeEventListener("app:approval-resolved", onApproval);
      window.removeEventListener("app:approval-required", onApproval);
      recovery.dispose();
    };
  }, [botId, historyPrimed, chatStreamRef, loadRecentHistory]);
}
