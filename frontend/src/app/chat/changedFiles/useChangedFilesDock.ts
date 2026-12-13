"use client";

import { useMemo } from "react";
import type { Message } from "../messageTypes";
import { useChatStore } from "../useChatStore";
import { aggregateLiveChangedFiles } from "./liveChangedFiles";
import { selectVisibleChangedFilesTurnId } from "./presenter";
import { actionableSummary, withAuthoritativeEvidence } from "./reconciliation";
import { useConversationChangedFiles } from "./useConversationChangedFiles";
import type { ChangedFilesSummary } from "./types";

/** The conversation changed-files query, keyed identically for every caller so
 *  the transcript rows and the dock share one fetch. */
export function useConversationChangedFilesFor(botId: string, userId: string, sessionId: string | null, messages: Message[]) {
  const revision = useMemo(
    () => messages
      .filter((message) => message.changedFiles?.turn_id)
      .map((message) => `${message.changedFiles!.turn_id}:${message.changedFiles!.files.length}`)
      .join("|"),
    [messages],
  );
  const anchorTurnId = selectVisibleChangedFilesTurnId(messages.map((message) => message.changedFiles));
  return useConversationChangedFiles({ botId, userId, sessionId, anchorTurnId, revision });
}

/**
 * TASK-3013: what the bottom dock shows. It does not flicker at turn end: live
 * files hand over to the conversation's pending files, with the just-saved
 * turn's own files bridging the refetch, so the dock (and the transcript space
 * reserved for it) keeps one height across completion.
 */
export function useChangedFilesDock(botId: string, userId: string, sessionId: string | null, messages: Message[]) {
  const conversation = useConversationChangedFilesFor(botId, userId, sessionId, messages);
  const liveTurns = useChatStore((state) => state.liveChangedFilesByBot?.[botId]);
  const live = useMemo(() => aggregateLiveChangedFiles(liveTurns), [liveTurns]);
  const latestTurn = useMemo<ChangedFilesSummary | null>(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const files = messages[i].changedFiles;
      if (files?.files.length) return files;
    }
    return null;
  }, [messages]);
  const latestSaved = latestTurn && actionableSummary(latestTurn);
  const pending = conversation.summary?.total_files ? conversation.summary : null;
  // The aggregate hasn't seen the just-saved turn yet: show that turn's files.
  const aggregateKnowsLatest = !!latestSaved && !!conversation.summary
    && (conversation.summary.turn_ids?.includes(latestSaved.turn_id) || conversation.summary.turn_id === latestSaved.turn_id);
  // Bridge only while that refetch is in flight; once it answers, a fully
  // committed conversation has no pending files and must not keep the dock.
  const bridging = latestSaved?.total_files && !aggregateKnowsLatest && conversation.isStale ? latestSaved : null;
  // TASK-3148: nothing live or uncommitted means no dock. Committed turns stay
  // reachable from their transcript rows.
  const summary = live ?? pending ?? bridging;
  return { summary, live: !!live, conversation, latestTurn: latestTurn && withAuthoritativeEvidence(latestTurn, conversation.summary) };
}
