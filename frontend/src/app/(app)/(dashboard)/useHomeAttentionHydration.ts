import { useEffect, useState } from "react";
import { useChatStore } from "@/app/chat/useChatStore";
import { rowToPending } from "@/app/chat/usePendingQuestionsHydration";
import { fetchPendingQuestions } from "@/app/chat/attentionQueueFetch";
import { onAppResync } from "@/lib/appResync";
import { groupRowsByBot } from "./homeAttentionRows";

/**
 * Cross-bot pending-question hydration for the home "Needs you" panel.
 * Approvals are hydrated app-wide by useCrossBotApprovalsHydration (mounted
 * once in the layout via PendingApprovalsSync), so this hook does not fetch them.
 * True once the questions have been read, or couldn't be.
 */
export function useHomeAttentionHydration(botIdsKey: string, userId: string): boolean {
  const [readFor, setReadFor] = useState<string | null>(null);
  const readKey = `${userId}\0${botIdsKey}`;
  useEffect(() => {
    const botIds = botIdsKey ? botIdsKey.split("\0") : [];
    if (!botIds.length || !userId) return;
    let cancelled = false;

    const loadQuestions = async () => {
      const state = useChatStore.getState();
      const before = new Map(botIds.map((id) => [id, state.pendingQuestionsByBot[id]]));
      try {
        const groups = groupRowsByBot(await fetchPendingQuestions(botIds, userId), botIds);
        if (cancelled) return;
        for (const botId of botIds) {
          if (useChatStore.getState().pendingQuestionsByBot[botId] === before.get(botId)) {
            useChatStore.getState().resetPendingQuestions(botId, groups.get(botId)!.map(rowToPending));
          }
        }
      } catch {
        // Best effort; unified events still supply live questions.
      }
      if (!cancelled) setReadFor(`${userId}\0${botIdsKey}`);
    };

    void loadQuestions();
    // TASK-3198: a reconnect or wake may have missed question events.
    const offResync = onAppResync(() => void loadQuestions());
    return () => {
      cancelled = true;
      offResync();
    };
  }, [botIdsKey, userId]);
  return readFor === readKey;
}
