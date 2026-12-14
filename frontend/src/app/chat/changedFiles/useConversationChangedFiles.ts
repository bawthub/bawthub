"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  conversationChangedFilesQueryKey,
  fetchConversationChangedFiles,
} from "./api";
import { keepNewerChangedFiles } from "./changedFilesLive";
import { resolveChangedFilesPresenterTurnId } from "./presenter";
import type { ConversationChangedFilesResult } from "./types";

/**
 * The conversation's changed-file aggregate. Streaming first (TASK-3207):
 * read once on load, then patched from `changed_files_changed` frames by the
 * app-wide useChangedFilesLiveSync, which also handles app:resync. No re-read
 * on a new turn, on another bot's turn_complete, or on focus.
 */
export function useConversationChangedFiles(args: {
  botId: string;
  userId: string;
  sessionId: string | null;
  anchorTurnId: string | null;
}) {
  const queryClient = useQueryClient();
  const queryKey = conversationChangedFilesQueryKey(
    args.botId,
    args.userId,
    args.sessionId,
  );
  const query = useQuery<ConversationChangedFilesResult>({
    queryKey,
    // The anchor only picks the "other turns" split; it is read at fetch time,
    // so a new turn doesn't make a new key (and a new read).
    queryFn: async () => keepNewerChangedFiles(
      await fetchConversationChangedFiles(args.botId, args.userId, args.sessionId, args.anchorTurnId),
      queryClient.getQueryData<ConversationChangedFilesResult>(queryKey),
    ),
    enabled: !!args.botId && !!args.userId,
    staleTime: Infinity,
  });

  const presenterTurnId = resolveChangedFilesPresenterTurnId(
    args.anchorTurnId,
    query.data?.summary,
  );

  return {
    presenterTurnId,
    summary: query.data?.summary ?? null,
    otherSummary: query.data?.otherSummary ?? null,
    resolvedSessionId: query.data?.sessionId ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    refresh: () => queryClient.invalidateQueries({ queryKey }),
  };
}
