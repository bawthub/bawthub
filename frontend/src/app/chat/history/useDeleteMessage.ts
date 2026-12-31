"use client";

/**
 * handleDeleteMessage — optimistic store removal + DELETE against the
 * history API.  Extracted verbatim from ChatUI.tsx (TASK-193 phase 7):
 * ChatUI composes, it never implements — this was the last fetch() living
 * in the orchestrator.
 */
import { forgetUnsentWords } from "../stream/unsentWords";
import { useCallback } from "react";
import { notify } from "@/lib/notifications/notify";
import { RequestError, serverErrorAlreadyShown } from "@/lib/requestError";
import { useChatStore } from "../useChatStore";
import { notifyTimelineWrite } from "../timeline/timelineEvents";

export async function deleteChatMessage(selectedBot: string, messageId: string): Promise<void> {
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
  forgetUnsentWords(messageId);
  try {
    const params = new URLSearchParams({ botId: selectedBot });
    const res = await fetch(
      `/api/chat/history/${encodeURIComponent(messageId)}?${params.toString()}`,
      { method: "DELETE" },
    );
    // A 4xx/5xx resolves the fetch (no throw), so status must be checked
    // explicitly or the failure slips through as a "success".
    //
    // 404 is NOT a failure to restore from: the server has nothing under this
    // id, in history or in a turn log (TASK-4223: what a turn log would bring
    // back is hidden, or refused with 409). It was deleted in another window,
    // or it is a client-only bubble (session-reset synthetics and the like).
    // Restoring those made them permanently undeletable.
    if (res.status === 404) {
      console.warn(
        `[ChatUI] Delete: message ${messageId} not found server-side — removed locally only.`,
      );
      return;
    }
    if (!res.ok) {
      throw new RequestError(res.status === 409
        ? "That message is still being saved. Try deleting it again in a moment."
        : "Couldn't delete that message. Try again.", res.status);
    }
    notifyTimelineWrite(selectedBot);
  } catch (err) {
    console.error("[ChatUI] Failed to delete message:", err);
    // Restore the message so the user sees the delete didn't stick.
    if (doomed) useChatStore.getState().appendMessages(selectedBot, [doomed]);
    if (!serverErrorAlreadyShown(err)) {
      notify.error(err instanceof RequestError ? err.message : "Couldn't delete that message. Try again.", { source: "chat" });
    }
  }
}

export function useDeleteMessage(selectedBot: string) {
  return useCallback((messageId: string) => deleteChatMessage(selectedBot, messageId), [selectedBot]);
}
