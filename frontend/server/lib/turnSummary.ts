export type TurnSummary = { preview: string | null; messageId: string | null };

/** TASK-2921: the bell keeps the reply's full text and the message it opens. */
export function turnSummary(payload: Record<string, unknown>): TurnSummary {
  const text = [payload.response, payload.response_preview]
    .find((value): value is string => typeof value === "string" && value.trim() !== "");
  const id = [payload.assistant_message_id, payload.trigger_message_id]
    .find((value): value is string => typeof value === "string" && value !== "");
  return { preview: text ? text.trim().slice(0, 4000) : null, messageId: id ?? null };
}
