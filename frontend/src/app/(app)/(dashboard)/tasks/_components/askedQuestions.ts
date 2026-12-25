import { useState } from "react";
import type { PendingQuestion, ResolvedQuestion } from "@/app/chat/useChatStore";

type ByBot<T> = Record<string, Record<string, T>>;
/** The newest question seen open per bot since the page opened. */
export type AskedQuestions = Record<string, PendingQuestion>;

/** Returns the same object when nothing newer is open. */
export function rememberAsked(asked: AskedQuestions, pending: ByBot<PendingQuestion>): AskedQuestions {
  let next = asked;
  for (const [botId, bucket] of Object.entries(pending)) {
    for (const question of Object.values(bucket)) {
      const known = next[botId];
      if (known && (known.toolUseId === question.toolUseId || known.receivedAt >= question.receivedAt)) continue;
      next = { ...next, [botId]: question };
    }
  }
  return next;
}

/** Questions the user closed while watching. One per bot, so records never pile up. */
export function closedWhileOpen(
  asked: AskedQuestions, pending: ByBot<PendingQuestion>, resolved: ByBot<ResolvedQuestion>,
): Array<{ botId: string; question: PendingQuestion; resolution: ResolvedQuestion }> {
  return Object.entries(asked).flatMap(([botId, question]) => {
    const resolution = resolved[botId]?.[question.toolUseId];
    if (pending[botId]?.[question.toolUseId] || !resolution) return [];
    return resolution.status === "answered" || resolution.status === "skipped" ? [{ botId, question, resolution }] : [];
  });
}

/** Lets Relay's question card turn into its record when answered instead of vanishing. */
export function useAskedQuestions(pending: ByBot<PendingQuestion>): AskedQuestions {
  const [asked, setAsked] = useState<AskedQuestions>({});
  // Derived during render (React's "adjust state on prop change" pattern).
  const next = rememberAsked(asked, pending);
  if (next !== asked) setAsked(next);
  return next;
}
