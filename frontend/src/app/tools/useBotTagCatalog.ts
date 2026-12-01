"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { toolsApi, type BotTag } from "./api";

export const BOT_TAGS_QUERY_KEY = ["bot-tags"] as const;

/** The bot tag catalog (TASK-1329), shared by the bot editor and /tools/bot-tags. */
export function useBotTagCatalog({ enabled = true }: { enabled?: boolean } = {}) {
  const queryClient = useQueryClient();
  const query = useQuery<BotTag[]>({
    queryKey: BOT_TAGS_QUERY_KEY,
    queryFn: toolsApi.listBotTags,
    staleTime: 30_000,
    enabled,
  });
  /** Refetch after a catalog edit or an assignment change ("used by" moves). */
  const invalidate = useCallback(
    () => queryClient.invalidateQueries({ queryKey: BOT_TAGS_QUERY_KEY }),
    [queryClient],
  );
  return { ...query, invalidate };
}
