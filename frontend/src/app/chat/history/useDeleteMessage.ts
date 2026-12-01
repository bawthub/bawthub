"use client";

/**
 * handleDeleteMessage — optimistic store removal + DELETE against the
 * history API.  Extracted verbatim from ChatUI.tsx (TASK-193 phase 7):
 * ChatUI composes, it never implements — this was the last fetch() living
 * in the orchestrator.
 */
import { useCallback } from "react";
import { useChatStore } from "../useChatStore";
import { notifyTimelineWrite } from "../timeline/timelineEvents";

export function useDeleteMessage(selectedBot: string) {
  const handleDeleteMessage = useCallback(async (messageId: string) => {
    if (!selectedBot) return;
    // Snapshot the message BEFORE the optimistic removal so we can put it back
    // if the backend delete fails — otherwise a failed delete is invisible (the
    // message just silently returns on the next DB refresh, which is exactly the
    // bug that hid the missing backend route). appendMessages dedupes by id and
    // re-sorts by timestamp, so re-inserting restores it to its original spot.
    const doomed = useChatStore
      .getState()
      .getBotState(selectedBot)
      .messages.find((m) => m.id === messageId);
    useChatStore.getState().removeMessage(selectedBot, messageId);
    try {
      const params = new URLSearchParams({ botId: selectedBot });
      const res = await fetch(
        `/api/chat/history/${encodeURIComponent(messageId)}?${params.toString()}`,
        { method: "DELETE" },
      );
      // A 4xx/5xx resolves the fetch (no throw), so status must be checked
      // explicitly or the failure slips through as a "success".
      //
      // 404 is NOT a failure to restore from: it means the server never had
      // this id — a client-only bubble (turn-complete fallback commits,
      // session-reset synthetics, and second-window inserts all mint UUIDs
      // that may never reach the DB). Restoring on 404 made those phantoms
      // permanently undeletable: delete → 404 → restore → repeat. Keep the
      // optimistic removal; if a real server row with the same content
      // exists under a different id, the next history merge resurfaces it
      // and deleting THAT bubble goes through normally.
      if (res.status === 404) {
        console.warn(
          `[ChatUI] Delete: message ${messageId} not found server-side — removed locally only.`,
        );
        return;
      }
      if (!res.ok) throw new Error(`Delete failed: HTTP ${res.status}`);
      notifyTimelineWrite(selectedBot);
    } catch (err) {
      console.error("[ChatUI] Failed to delete message:", err);
      // Restore the message so the user sees the delete didn't stick.
      if (doomed) useChatStore.getState().appendMessages(selectedBot, [doomed]);
    }
  }, [selectedBot]);

  return handleDeleteMessage;
}
