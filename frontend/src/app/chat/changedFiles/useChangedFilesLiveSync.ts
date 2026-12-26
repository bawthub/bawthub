"use client";

import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { onAppResync } from "@/lib/appResync";
import { applyChangedFilesChanged, assembleChangedFilesChunk, eventTargetsConversation, parseChangedFilesChanged } from "./changedFilesLive";
import type { ConversationChangedFilesResult } from "./types";
import { onAppEvent } from "@/lib/appEvents";

const ROOT = "conversation-changed-files";

/**
 * Apply one `changed_files_changed` frame to every cached conversation it
 * targets, mounted or not (codex B5: a chat you switched away from must not
 * come back with files a commit or worktree merge already cleared).
 */
export function applyChangedFilesFrame(queryClient: QueryClient, detail: unknown): void {
  const parsed = parseChangedFilesChanged(assembleChangedFilesChunk(detail));
  if (!parsed) return;
  for (const query of queryClient.getQueryCache().findAll({ queryKey: [ROOT, parsed.bot_id, parsed.user_id] })) {
    const keySession = query.queryKey[3] === "active" ? null : String(query.queryKey[3]);
    const cached = query.state.data as ConversationChangedFilesResult | undefined;
    if (!eventTargetsConversation(keySession, cached, parsed)) continue;
    const next = applyChangedFilesChanged(cached, parsed);
    // Never a read: every frame carries its rows (TASK-3207 codex r2).
    if (next !== cached) queryClient.setQueryData(query.queryKey, next);
  }
}

/**
 * TASK-3207: one app-wide listener keeps every conversation changed-file cache
 * current from the stream; app:resync (reconnect, wake) re-reads open ones and
 * marks closed ones stale so they re-read when reopened.
 */
export function useChangedFilesLiveSync(): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    const offFrame = onAppEvent("app:changed-files-changed", (detail) => applyChangedFilesFrame(queryClient, detail));
    const offResync = onAppResync(() => { void queryClient.invalidateQueries({ queryKey: [ROOT] }); }, undefined, { spread: true });
    return () => {
      offFrame();
      offResync();
    };
  }, [queryClient]);
}
