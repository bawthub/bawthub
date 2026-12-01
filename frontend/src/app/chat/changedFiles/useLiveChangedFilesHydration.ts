"use client";
import { APP_RESYNC_EVENT } from "@/app/chat/stream/appResync";

import { useEffect, useMemo } from "react";
import { useChatStore } from "../useChatStore";
import type { ChangedFilesSummary } from "./types";

interface ActiveTurnRecord {
  id?: string;
  changed_files?: ChangedFilesSummary | null;
}

const EMPTY_TURN_IDS: string[] = [];

/** Apply a turn-logs snapshot; entries a live event touched after the request
 * started are newer than the snapshot and are left alone. */
export function applyLiveChangedFilesSnapshot(
  botId: string,
  activeTurns: ActiveTurnRecord[],
  requestStartedAt: number,
): void {
  const activeTurnIds = new Set(
    activeTurns.flatMap((turn) => turn.id ? [turn.id] : []),
  );
  const store = useChatStore.getState();
  const hydrated = store.liveChangedFilesByBot?.[botId] ?? {};
  for (const turnId of Object.keys(hydrated)) {
    if (!activeTurnIds.has(turnId)) store.clearLiveChangedFiles(botId, turnId);
  }
  for (const turn of activeTurns) {
    const summary = turn.changed_files;
    if (!turn.id || !summary?.files.length) continue;
    const existing = hydrated[turn.id];
    if (existing && existing.updatedAt >= requestStartedAt) continue;
    store.setLiveChangedFiles(botId, turn.id, summary, Date.now() / 1000);
  }
}

/** Recover cumulative file events missed before mount/HMR/SSE reconnect. */
export function useLiveChangedFilesHydration(botId: string): void {
  const activeTurnIds = useChatStore(
    (state) => state.activeTurnsByBot[botId] ?? EMPTY_TURN_IDS,
  );
  const activeTurnKey = useMemo(() => [...activeTurnIds].sort().join(","), [activeTurnIds]);

  useEffect(() => {
    let controller: AbortController | null = null;

    const hydrate = () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const requestStartedAt = Date.now() / 1000;
      void (async () => {
        try {
          const params = new URLSearchParams({
            bot_id: botId,
            active_only: "true",
            limit: "20",
          });
          const response = await fetch(
            `/api/chat/turn-logs?${params.toString()}`,
            { cache: "no-store", signal },
          );
          if (!response.ok) return;
          const payload = (await response.json()) as { turns?: ActiveTurnRecord[] };
          applyLiveChangedFilesSnapshot(botId, payload.turns ?? [], requestStartedAt);
        } catch (error) {
          if (!(error instanceof DOMException && error.name === "AbortError")) {
            // Best-effort durability path; live events and completion backfill remain.
          }
        }
      })();
    };

    hydrate();
    window.addEventListener(APP_RESYNC_EVENT, hydrate);
    return () => {
      controller?.abort();
      window.removeEventListener(APP_RESYNC_EVENT, hydrate);
    };
  }, [activeTurnKey, botId]);
}
