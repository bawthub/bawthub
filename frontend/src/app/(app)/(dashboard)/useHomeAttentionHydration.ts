import { useEffect } from "react";
import { useChatStore } from "@/app/chat/useChatStore";
import { rowToPending } from "@/app/chat/usePendingQuestionsHydration";
import { fetchPendingQuestions } from "@/app/chat/attentionQueueFetch";
import { onAppResync } from "@/app/chat/stream/appResync";
import { groupRowsByBot } from "./homeAttentionRows";

/**
 * Cross-bot pending-question hydration for the home "Needs you" panel.
 * Approvals are hydrated app-wide by useCrossBotApprovalsHydration (mounted
 * once in the layout via PendingApprovalsSync), so this hook does not fetch them.
 */
export function useHomeAttentionHydration(botIdsKey: string, userId: string) {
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
    };

    void loadQuestions();
    // TASK-3198: a reconnect or wake may have missed question events.
    const offResync = onAppResync(() => void loadQuestions());
    return () => {
      cancelled = true;
      offResync();
    };
  }, [botIdsKey, userId]);
}
