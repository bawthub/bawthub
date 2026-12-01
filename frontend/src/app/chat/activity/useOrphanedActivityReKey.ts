/**
 * Re-key orphaned turn-id activity keys (e.g. "turn-xxx") to their actual
 * message IDs (e.g. "turn-xxx-user") in the Zustand store.  Runs as a
 * side-effect keyed on id signatures, so content chunks do not re-run the
 * matching; the signatures themselves are memoized on their inputs. The body is
 * wrapped in useEffectEvent so we can keep the dep array minimal without
 * tripping react-hooks/exhaustive-deps.
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 4).
 */
import { useEffect, useEffectEvent, useMemo } from "react";
import { useChatStore, type Message } from "../useChatStore";
import type { ToolActivityCall } from "./agentActivity";
import { isUnresolvedTurnBucket } from "./orphanActivity";

export interface UseOrphanedActivityReKeyArgs {
  selectedBot: string;
  messages: Message[];
  activityByMessageId: Record<string, ToolActivityCall[]>;
  /** Store-derived active stream message id (render value, drives re-runs). */
  activeStreamingMessageId: string | null;
}

export function useOrphanedActivityReKey({
  selectedBot,
  messages,
  activityByMessageId,
  activeStreamingMessageId,
}: UseOrphanedActivityReKeyArgs): void {
  const turnMap = useChatStore((state) => state.bots[selectedBot]?.turnToMessageId);
  const reKeyOrphanedActivity = useEffectEvent(() => {
    if (!selectedBot) return;
    const activity = activityByMessageId;
    const msgIds = new Set(messages.map((m) => m.id));
    const currentTurnMap = useChatStore.getState().getBotState(selectedBot).turnToMessageId;
    // A missing canonical message is not an unresolved turn. Only an exact
    // turn mapping or a known synthetic turn-log user row proves ownership;
    // borrowing the active stream (or sole loaded user) can cross threads.
    const reKeyMap: Record<string, string> = {};
    for (const [key, calls] of Object.entries(activity)) {
      if (msgIds.has(key) || !isUnresolvedTurnBucket(key, calls)) continue;
      const mapped = currentTurnMap[key];
      const match = messages.find((m) => m.role === "user" && m.id === `${key}-user`);
      if (mapped && msgIds.has(mapped)) reKeyMap[key] = mapped;
      else if (match?.id) reKeyMap[key] = match.id;
    }
    if (Object.keys(reKeyMap).length > 0) {
      useChatStore.getState().reKeyActivityByMapping(selectedBot, reKeyMap);
    }
  });
  // Re-run when an exact turn mapping or its user row arrives, even if the
  // activity bucket and active stream remain unchanged. Ignore content chunks.
  const activityKeysSig = useMemo(() => Object.keys(activityByMessageId).join(","), [activityByMessageId]);
  const messageIdsSig = useMemo(() => messages.map((message) => message.id).join(","), [messages]);
  const unresolvedTurnMappingSig = useMemo(() => Object.entries(activityByMessageId)
    .filter(([key, calls]) => isUnresolvedTurnBucket(key, calls))
    .map(([key]) => `${key}:${turnMap?.[key] ?? ""}`).join(","), [activityByMessageId, turnMap]);
  useEffect(() => {
    reKeyOrphanedActivity();
  }, [selectedBot, activityKeysSig, messageIdsSig, unresolvedTurnMappingSig, activeStreamingMessageId]);
}
