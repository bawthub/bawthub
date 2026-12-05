import { makeMessageId } from "./makeMessageId";
import { resolvedAuthorOr, type MessageAuthor } from "./messageAuthor";
import type { useChatStreamActions } from "./stream/ChatStreamContext";

export type QuestionResponse = { question_id: string; selected: string[]; other?: string };

/**
 * Record an AskUserQuestion answer or dismissal, and start the continuation
 * turn when the server says the held turn can't take it live. Shared by the
 * inline card and the docked question so both send the same request.
 * Throws with the server's detail on failure; callers own their UI state.
 */
export async function submitQuestionAnswer({
  questionId,
  botId,
  userId,
  responses,
  dismiss,
  chatStream,
  viewerAuthor = null,
}: {
  questionId: string;
  botId: string;
  userId: string | null;
  responses: QuestionResponse[];
  dismiss: boolean;
  chatStream: ReturnType<typeof useChatStreamActions>;
  /** Resolved viewer presentation, so the first frame already has its color. */
  viewerAuthor?: MessageAuthor | null;
}): Promise<{ answer: string | null }> {
  const body = dismiss
    ? { botId, userId: userId ?? undefined, dismiss: true }
    : { botId, userId: userId ?? undefined, responses };
  const res = await fetch(`/api/chat/questions/${encodeURIComponent(questionId)}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as
    | { ok?: boolean; detail?: string; live?: boolean; answer?: string; continuation_prompt?: string; parent_turn_id?: string }
    | null;
  if (!res.ok || !data?.ok) throw new Error(data?.detail || `request failed (${res.status})`);

  const continuation = data.continuation_prompt || "";
  // Only a deferred answer starts another stream; a live answer continues the
  // existing tool call and its already-open stream.
  if (!data.live && continuation && userId) {
    void chatStream
      .startStream({
        botId,
        userId,
        userMessage: {
          id: makeMessageId(),
          role: "user",
          content: continuation,
          // Same authors the composer attaches, so the row never paints as
          // "Unknown participant" before history hydrates it.
          author: resolvedAuthorOr("user", userId, viewerAuthor),
          timestamp: new Date().toISOString(),
        },
        assistantAuthor: resolvedAuthorOr("bot", botId, null),
        isAgentBot: true,
        parentTurnId: data.parent_turn_id,
        answeredQuestionId: questionId,
      })
      .catch(() => {
        /* shared stream context records the visible error state */
      });
  }
  return { answer: data.answer || continuation || null };
}
