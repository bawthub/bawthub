import { APP_RESYNC_EVENT, parseAppResync } from "@/app/chat/stream/appResync";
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
    let inFlight: Promise<void> | null = null;
    const reconcile = async () => {
      if (chatStreamRef.current.getStreamsForBot(botId)
        .some((stream) => stream.status === "streaming")) return;
      // TASK-3013: collapse overlapping triggers into one fetch.
      if (inFlight) return inFlight;
      // Non-destructive merge: preserves live local messages and scroll lock.
      inFlight = loadRecentHistory(false).finally(() => { inFlight = null; });
      return inFlight;
    };
    const recovery = createRestartRecoverySchedule({ reconcile });
    // The long-gap path does an authoritative tail replacement. Its ordinary
    // additive reconnect schedule could race and reintroduce stale local rows.
    let skipNextHello = false;
    const onLongGap = () => { skipNextHello = true; };
    const onSseConnected = (event: Event) => {
      if (skipNextHello) { skipNextHello = false; return; }
      // TASK-3013: a tab return (wake) is not a server restart. TASK-2029
      // still reconnects the stream; one quiet catch-up read is enough. The
      // bounded restart schedule stays for reconnect/online/connect.
      if (parseAppResync((event as CustomEvent).detail).reason === "wake") { void reconcile(); return; }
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
