"use client";
import { APP_RESYNC_EVENT } from "@/app/chat/stream/appResync";

import { useEffect } from "react";
import { useChatStore } from "../useChatStore";
import { fetchTurnLogs, type TurnLogRecord } from "../turnLogs";

/** Apply a turn-logs snapshot. The stream is newer than any snapshot
 * (TASK-3179): an entry a live event touched after the request started is
 * neither replaced nor deleted, and a turn whose turn_complete already
 * arrived is never revived as live. */
export function applyLiveChangedFilesSnapshot(
  botId: string,
  activeTurns: TurnLogRecord[],
  requestStartedAt: number,
): void {
  const activeTurnIds = new Set(
    activeTurns.flatMap((turn) => turn.id ? [turn.id] : []),
  );
  const store = useChatStore.getState();
  const hydrated = store.liveChangedFilesByBot?.[botId] ?? {};
  for (const [turnId, entry] of Object.entries(hydrated)) {
    if (!activeTurnIds.has(turnId) && entry.updatedAt < requestStartedAt) store.clearLiveChangedFiles(botId, turnId);
  }
  for (const turn of activeTurns) {
    const summary = turn.changed_files;
    if (!turn.id || !summary?.files.length) continue;
    if (store.turnCompletions[`${botId}:${turn.id}`]) continue;
    const existing = hydrated[turn.id];
    if (existing && existing.updatedAt >= requestStartedAt) continue;
    store.setLiveChangedFiles(botId, turn.id, summary, Date.now() / 1000);
  }
}

/** Recover cumulative file events missed before mount/HMR/SSE reconnect.
 * Runs on mount and app:resync only (TASK-3179): a live turn's start and
 * completion arrive as events, so they never refetch turn logs. */
export function useLiveChangedFilesHydration(botId: string): void {
  useEffect(() => {
    let controller: AbortController | null = null;

    const hydrate = () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const requestStartedAt = Date.now() / 1000;
      const params = new URLSearchParams({ bot_id: botId, active_only: "true", limit: "20" });
      // Best effort: live events and the completion backfill cover a failed read.
      void fetchTurnLogs(params, signal).then((turns) => {
        if (turns && !signal.aborted) applyLiveChangedFilesSnapshot(botId, turns, requestStartedAt);
      });
    };

    hydrate();
    window.addEventListener(APP_RESYNC_EVENT, hydrate);
    return () => {
      controller?.abort();
      window.removeEventListener(APP_RESYNC_EVENT, hydrate);
    };
  }, [botId]);
}
