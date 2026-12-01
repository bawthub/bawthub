import { useCallback, useState } from "react";
import { useChatStore, deduplicateMessages } from "../useChatStore";
import { messageTimestampToEpochSeconds } from "../chatTimestamps";
import { normalizeHistoryPayload } from "./normalize";
import { HISTORY_PAGE_SIZE } from "./constants";
import type { UseChatHistoryArgs } from "./useChatHistory";
import type { HistoryRequest, HistoryRequestOwner } from "./historyRequestOwner";
import type { HistoryPageOutcome } from "../viewport/promptSeek";

type Args = Pick<UseChatHistoryArgs, "selectedBot" | "selectedUser" | "sessionId" | "fetchToolActivity"> & {
  owner: HistoryRequestOwner;
};

/** Read cursors and rows at invocation/commit time, never from an old render. */
export function useHistoryPagination({ selectedBot, selectedUser, sessionId, fetchToolActivity, owner }: Args) {
  const [loading, setLoading] = useState<HistoryRequest | null>(null);
  const loadPage = useCallback(async (direction: "older" | "newer"): Promise<HistoryPageOutcome> => {
    const state = useChatStore.getState().getBotState(selectedBot);
    const newer = direction === "newer";
    const cursor = newer ? state.newestTimestamp : state.oldestTimestamp;
    if (!selectedBot || !(newer ? state.hasMoreNewer : state.hasMore) || cursor === null) return "exhausted";
    const request = owner.begin("page");
    if (!request) return "busy";
    setLoading(request);
    try {
      // Keep the ID tie-breaker at the server's current time boundary. Local
      // tail rows outside that boundary must not move the paging cursor.
      const boundaryRows = state.messages.filter(message =>
        message.id && !message.id.startsWith("history:")
          && (message.historyTimestamp ?? messageTimestampToEpochSeconds(message.timestamp)) === cursor);
      const persistedRows = boundaryRows.filter(message => message.historyTimestamp !== undefined);
      const boundaryIds = (persistedRows.length ? persistedRows : boundaryRows).map(message => message.id!);
      boundaryIds.sort();
      const idCursor = newer ? boundaryIds.at(-1) : boundaryIds[0];
      const cursorKey = newer ? "after" : "before";
      const params = new URLSearchParams({ botId: selectedBot, limit: String(HISTORY_PAGE_SIZE),
        [cursorKey]: idCursor ?? String(cursor), debug_scope: "1" });
      if (state.historyUsesUserFilter && selectedUser) params.set("user_id", selectedUser);
      if (sessionId) params.set("session_id", sessionId);
      let response = await fetch(`/api/chat/history?${params}`, { cache: "no-store" });
      if (!request.isCurrent()) return "stale";
      // An optimistic/pending ID may not be persisted yet. Preserve legacy
      // timestamp paging in that case, with one bounded retry in the same scope.
      if (response.status === 400 && idCursor) {
        params.set(cursorKey, String(cursor));
        response = await fetch(`/api/chat/history?${params}`, { cache: "no-store" });
      }
      if (!request.isCurrent()) return "stale";
      if (!response.ok) return "failed";
      const normalized = normalizeHistoryPayload(await response.json(), direction);
      if (!request.isCurrent()) return "stale";
      const current = useChatStore.getState().getBotState(selectedBot).messages;
      const merged = deduplicateMessages(newer
        ? [...current, ...normalized.messages] : [...normalized.messages, ...current]);
      const hasMore = normalized.messages.length > 0 && normalized.hasMore;
      if (normalized.messages.length > 0) useChatStore.getState().setMessages(selectedBot, merged);
      if (newer) {
        const last = normalized.messages.at(-1);
        const newest = last?.historyTimestamp ?? messageTimestampToEpochSeconds(last?.timestamp) ?? cursor;
        useChatStore.getState().setNewerPagination(selectedBot, hasMore, newest);
      } else {
        const oldest = normalized.oldestTimestamp ?? messageTimestampToEpochSeconds(merged[0]?.timestamp) ?? cursor;
        useChatStore.getState().setPagination(selectedBot, hasMore, oldest);
      }
      if (normalized.messages.length > 0) void fetchToolActivity(merged, state.historyUsesUserFilter, true);
      // Scroll preservation belongs exclusively to the scroll controller.
      return "loaded";
    } catch (error) {
      if (!request.isCurrent()) return "stale";
      console.error(`Failed to load ${direction} messages:`, error);
      return "failed";
    } finally {
      request.finish();
      setLoading(current => current === request ? null : current);
    }
  }, [selectedBot, selectedUser, sessionId, fetchToolActivity, owner]);
  return {
    isLoadingOlder: loading?.isCurrent() === true,
    loadOlderMessages: useCallback(() => loadPage("older"), [loadPage]),
    loadNewerMessages: useCallback(() => loadPage("newer"), [loadPage]),
  };
}
