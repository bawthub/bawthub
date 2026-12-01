/**
 * Network actions behind Relay action cards (question answer, idle directive).
 * Each resolves to a result instead of throwing so the card can keep itself
 * (and the user's input) on screen and show the failure.
 */

export type RelayActionResult = { ok: true } | { ok: false; error: string };

type FetchLike = typeof fetch;

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export interface RelayAnswerInput {
  questionId: string;
  botId: string;
  userId: string;
  skip: boolean;
  responses: unknown[];
}

/**
 * Record a question answer, then dispatch its continuation turn. Only a failed
 * answer POST is reported: once recorded, the continuation is best-effort like
 * the main-chat AskUserQuestionInline flow (a retry would re-answer).
 */
export async function submitRelayAnswer(
  { questionId, botId, userId, skip, responses }: RelayAnswerInput,
  fetchImpl: FetchLike = fetch,
): Promise<RelayActionResult> {
  let data: { ok?: boolean; detail?: string; continuation_prompt?: string; parent_turn_id?: string } | null;
  try {
    const res = await fetchImpl(`/api/chat/questions/${encodeURIComponent(questionId)}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ botId, userId, ...(skip ? { dismiss: true } : { responses }) }),
    });
    data = (await res.json().catch(() => null)) as typeof data;
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.detail || `Failed to send answer (${res.status})` };
    }
  } catch (err) {
    return { ok: false, error: errorMessage(err, "Failed to send answer") };
  }
  // The answer endpoint does not resume the bot; dispatch the continuation.
  // A dismiss returns an empty prompt, so no turn is dispatched.
  const continuation = data.continuation_prompt?.trim();
  if (continuation) {
    void fetchImpl("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: continuation }],
        botId,
        user: userId,
        include_summaries: true,
        answered_question_id: questionId,
        ...(data.parent_turn_id ? { parent_turn_id: data.parent_turn_id } : {}),
      }),
    }).catch(() => {
      /* the Relay feed reflects the resumed turn (or its absence) via events */
    });
  }
  return { ok: true };
}

/** Send an idle-bot directive as a chat turn. */
export async function sendRelayDirective(
  { botId, userId, content }: { botId: string; userId: string; content: string },
  fetchImpl: FetchLike = fetch,
): Promise<RelayActionResult> {
  try {
    const res = await fetchImpl("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content }], botId, user: userId }),
    });
    if (!res.ok) return { ok: false, error: `Failed to send directive (${res.status})` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err, "Failed to send directive") };
  }
}

/** Run a task dispatch call, converting a throw into a result. */
export async function runRelayDispatch(dispatch: () => Promise<unknown>): Promise<RelayActionResult> {
  try {
    await dispatch();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err, "Dispatch failed") };
  }
}
