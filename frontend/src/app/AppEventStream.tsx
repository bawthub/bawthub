"use client";

import { refreshSavingEntries } from "./chat/responseAudio/responseAudioStore";
import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { applyBotProfileChanged, useBots } from "@/lib/useBots";
import { useChatStore } from "./chat/useChatStore";
import { fetchRunningTurns } from "./chat/turnLogs";
import { recoveryBotIds } from "./chat/history/longGapRecovery";
import { forEachDisplayedThread } from "./chat/threads/currentDisplayedThread";
import { getPalette } from "@/lib/botColorUtils";
import { useBotColors } from "@/lib/bots/useBotColors";
import { registerChatDebugBotColors } from "./chat/chatDebug";
import { useUnifiedEventStream } from "./chat/useUnifiedEventStream";
import { useProviderBalanceEvents } from "./chat/usage/useProviderBalanceEvents";
import { useAppStore } from "@/lib/useAppStore";
import { useComingUpChanges } from "@/lib/useComingUpChanges";
import { useTaskChangedEvents } from "./tasks/useTaskChangedEvents";
import { useSystemEventHistory } from "./notifications/useSystemEventHistory";
import { onAppResync } from "@/lib/appResync";
import { reconcileBotTalking } from "./notifications/reconcileBotTalking";
import { emitAppEvent, onAppEvent } from "@/lib/appEvents";

/**
 * App-level SSE connection. Mounts once inside the provider tree and writes
 * all tool events to the shared Zustand store. No component-specific logic —
 * chat, voice, and any future consumer just reads the store.
 */
export default function AppEventStream() {
  const client = useQueryClient();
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
  useComingUpChanges(userId);
  useSystemEventHistory(userId);

  useEffect(() => {
    // Profiles are global, unlike turn events. One shared query update
    // reaches every mounted model picker/nav without refetching on a timer.
    const offProfileChanged = onAppEvent("app:bot-profile-changed", (detail) => applyBotProfileChanged(client, detail));
    // Reconcile after a disconnected tab missed a change (and at first connect,
    // closing the race between the initial bots fetch and SSE subscription).
    const offTalking = onAppResync(() => { void reconcileBotTalking(); });
    const offResync = onAppResync(() => { void invalidateBots(); void refreshSavingEntries(); }, undefined, { spread: true });
    return () => {
      offProfileChanged();
      offTalking();
      offResync();
    };
  }, [client, invalidateBots]);

  useEffect(() => {
    let disposed = false;
    let inFlight = false;
    const offLongGap = onAppEvent("app:sse-long-gap", (detail) => {
      if (inFlight || detail?.userId !== userId) return;
      inFlight = true;
      void (async () => {
        // A missed turn_start is absent from the local store. Ask the DB which
        // bots have open turns, and also include locally tracked turns that
        // finished during the gap (their last reply still needs a rebase).
        const tracked = Object.keys(useChatStore.getState().activeTurnsByBot);
        // A failed read still leaves the local markers as recovery targets.
        const serverActive = (await fetchRunningTurns() ?? []).map((turn) => turn.bot_id);
        if (disposed) return;
        // A turn can have started AND finished while the tab slept, leaving
        // no active marker on either side. Include mounted panes as well.
        const displayed: string[] = [];
        forEachDisplayedThread((id) => displayed.push(id));
        const targets = recoveryBotIds(tracked, serverActive, displayed);
        // Never sweep the full bot catalog. A mounted pane does a scoped DB
        // rebase; an off-screen bot's cache reloads on its next visit.
        for (const id of targets) useChatStore.getState().setHistoryLoaded(id, false);
        emitAppEvent("app:active-history-reconcile", { botIds: targets, userId });
      })().finally(() => { inFlight = false; });
    });
    return () => {
      disposed = true;
      offLongGap();
    };
  }, [userId]);

  return null;
}
