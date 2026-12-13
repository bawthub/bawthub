"use client";

import { refreshSavingEntries } from "./chat/responseAudio/responseAudioStore";
import { useEffect, useMemo } from "react";
import { useBots } from "@/lib/useBots";
import { useChatStore } from "./chat/useChatStore";
import { recoveryBotIds } from "./chat/history/longGapRecovery";
import { forEachDisplayedThread } from "./chat/threads/currentDisplayedThread";
import { getPalette } from "@/lib/botColorUtils";
import { useBotColors } from "./chat/useBotColors";
import { registerChatDebugBotColors } from "./chat/chatDebug";
import { useUnifiedEventStream } from "./chat/useUnifiedEventStream";
import { useProviderBalanceEvents } from "./chat/usage/useProviderBalanceEvents";
import { useAppStore } from "./useAppStore";
import { useTaskChangedEvents } from "./tasks/useTaskChangedEvents";
import { useSystemEventHistory } from "./notifications/useSystemEventHistory";
import { onAppResync } from "./chat/stream/appResync";
import { reconcileBotTalking } from "./notifications/reconcileBotTalking";

/**
 * App-level SSE connection. Mounts once inside the provider tree and writes
 * all tool events to the shared Zustand store. No component-specific logic —
 * chat, voice, and any future consumer just reads the store.
 */
export default function AppEventStream() {
  const { bots, isLoading: botsLoading, invalidateBots } = useBots();
  const colorMap = useBotColors();
  const botIds = useMemo(() => bots.map((b) => b.slug), [bots]);
  const userId = useAppStore((s) => s.selectedUser);

  useEffect(() => {
    const colors: Record<string, string> = {};
    for (const bot of bots) {
      colors[bot.slug] = getPalette(colorMap, bot.color).swatchColor;
    }
    registerChatDebugBotColors(colors);
  }, [bots, colorMap]);

  useUnifiedEventStream({
    botIds,
    userId,
    // Config-only SSE stays subscribed before a user is selected. With a user,
    // wait for the bot list so the stream opens once with its final scope
    // instead of reconnecting (and resyncing everything) when it arrives.
    enabled: !userId || !botsLoading,
  });
  useTaskChangedEvents();
  useProviderBalanceEvents();
  useSystemEventHistory(userId);

  useEffect(() => {
    // Profiles are global, unlike turn events. One shared query invalidation
    // updates every mounted model picker/nav without refetching on a timer.
    const onProfileChanged = () => { void invalidateBots(); };
    window.addEventListener("app:bot-profile-changed", onProfileChanged);
    // Reconcile after a disconnected tab missed a change (and at first connect,
    // closing the race between the initial bots fetch and SSE subscription).
    const offResync = onAppResync(() => {
      void invalidateBots(); void refreshSavingEntries(); void reconcileBotTalking();
    });
    return () => {
      window.removeEventListener("app:bot-profile-changed", onProfileChanged);
      offResync();
    };
  }, [invalidateBots]);

  useEffect(() => {
    let disposed = false;
    let inFlight = false;
    const onLongGap = (event: Event) => {
      if (inFlight || (event as CustomEvent<{ userId: string }>).detail?.userId !== userId) return;
      inFlight = true;
      void (async () => {
        // A missed turn_start is absent from the local store. Ask the DB which
        // bots have open turns, and also include locally tracked turns that
        // finished during the gap (their last reply still needs a rebase).
        const tracked = Object.keys(useChatStore.getState().activeTurnsByBot);
        let serverActive: string[] = [];
        try {
          const res = await fetch("/api/chat/active-bots", { cache: "no-store" });
          if (res.ok) {
            const data = await res.json() as { activeBotIds?: string[] };
            serverActive = Array.isArray(data.activeBotIds) ? data.activeBotIds : [];
          }
        } catch { /* Local turn markers still provide a recovery target. */ }
        if (disposed) return;
        // A turn can have started AND finished while the tab slept, leaving
        // no active marker on either side. Include mounted panes as well.
        const displayed: string[] = [];
        forEachDisplayedThread((id) => displayed.push(id));
        const targets = recoveryBotIds(tracked, serverActive, displayed);
        // Never sweep the full bot catalog. A mounted pane does a scoped DB
        // rebase; an off-screen bot's cache reloads on its next visit.
        for (const id of targets) useChatStore.getState().setHistoryLoaded(id, false);
        window.dispatchEvent(new CustomEvent("app:active-history-reconcile", {
          detail: { botIds: targets, userId },
        }));
      })().finally(() => { inFlight = false; });
    };
    window.addEventListener("app:sse-long-gap", onLongGap);
    return () => {
      disposed = true;
      window.removeEventListener("app:sse-long-gap", onLongGap);
    };
  }, [userId]);

  return null;
}
