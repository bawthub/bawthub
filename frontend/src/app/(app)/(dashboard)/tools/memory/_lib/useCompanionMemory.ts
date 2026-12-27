import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { toolsApi, type CompanionMemoryStatus, type CompanionMoment } from "@/app/tools/api";
import { onAppEvent } from "@/lib/appEvents";
import { useAppStore } from "@/lib/useAppStore";
import { applyEvent, fromResponse, isEventFor, mergeMemories, type CompanionMemoryData } from "./companionMemory";
import { companionKeys } from "./memoryKeys";

/**
 * What a chat bot remembers about the signed-in person, and how its nightly
 * update is doing. Kept current by the server's `companion_memory` event; the
 * only other reads are the first and `app:resync`.
 */
export function useCompanionMemory(botId: string | null, { enabled = true }: { enabled?: boolean } = {}) {
  const client = useQueryClient();
  const user = useAppStore((s) => s.selectedUser);
  const bot = botId ?? "";
  const query = useQuery({
    queryKey: companionKeys.page(bot, user),
    queryFn: async () => fromResponse(
      await toolsApi.getCompanionMoments(bot), client.getQueryData<CompanionMemoryData>(companionKeys.page(bot, user))),
    enabled: enabled && bot !== "" && user !== "",
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  useEffect(() => onAppEvent("app:companion-memory-changed", (detail) => {
    if (!isEventFor(detail, bot, user)) return;
    const filter = { queryKey: companionKeys.page(bot, user), exact: true };
    client.setQueryData<CompanionMemoryData>(filter.queryKey, (old) => old && applyEvent(old, detail));
    // A read already on its way may be older than this. React Query reuses a first read unless it is cancelled.
    if (client.isFetching(filter)) void client.cancelQueries(filter).then(() => client.invalidateQueries(filter));
  }), [client, bot, user]);

  /** Show what the server answered to a change made here. */
  const show = useCallback((changes: { memories?: CompanionMoment[]; deleted?: string[]; status?: CompanionMemoryStatus }) => {
    client.setQueryData<CompanionMemoryData>(companionKeys.page(bot, user), (old) => old && {
      ...old,
      memories: mergeMemories(old.memories, changes.memories ?? [], changes.deleted),
      status: changes.status ?? old.status,
    });
  }, [client, bot, user]);

  return { query, data: query.data, show };
}
