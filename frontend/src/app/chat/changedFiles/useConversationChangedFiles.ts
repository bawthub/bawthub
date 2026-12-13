"use client";
import { APP_RESYNC_EVENT } from "@/app/chat/stream/appResync";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  conversationChangedFilesQueryKey,
  fetchConversationChangedFiles,
} from "./api";
import { resolveChangedFilesPresenterTurnId } from "./presenter";

export function useConversationChangedFiles(args: {
  botId: string;
  userId: string;
  sessionId: string | null;
  revision: string;
  anchorTurnId: string | null;
}) {
  const queryClient = useQueryClient();
  const queryKey = conversationChangedFilesQueryKey(
    args.botId,
    args.userId,
    args.sessionId,
  );
  const query = useQuery({
    queryKey: [...queryKey, args.anchorTurnId ?? "unanchored", args.revision],
    queryFn: () => fetchConversationChangedFiles(
      args.botId,
      args.userId,
      args.sessionId,
      args.anchorTurnId,
    ),
    // In continuous mode, an anchor is required. During `/new`, history briefly
    // clears changed-file metadata; disabling the unanchored key and retaining
    // prior data prevents a switch to the new empty active session.
    enabled: !!args.botId && !!args.userId && (!!args.sessionId || !!args.anchorTurnId),
    placeholderData: (previous) => previous,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    const refresh = () => { void queryClient.invalidateQueries({
      queryKey: conversationChangedFilesQueryKey(args.botId, args.userId, args.sessionId),
    }); };
    window.addEventListener("app:turn-complete", refresh);
    window.addEventListener(APP_RESYNC_EVENT, refresh);
    return () => {
      window.removeEventListener("app:turn-complete", refresh);
      window.removeEventListener(APP_RESYNC_EVENT, refresh);
    };
  }, [queryClient, args.botId, args.userId, args.sessionId]);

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
    /** True while the shown data is the previous key's, i.e. the refetch for
     *  the newest turn hasn't answered yet. */
    isStale: query.isLoading || query.isPlaceholderData,
    isError: query.isError,
    refresh: () => queryClient.invalidateQueries({ queryKey }),
  };
}
