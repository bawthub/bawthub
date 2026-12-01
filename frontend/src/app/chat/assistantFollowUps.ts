import type { Message } from "./useChatStore";
import { messageTimestampToEpochSeconds } from "./chatTimestamps";

/** Reply identity, not physical adjacency, decides which live bubble retires.
 * Concurrent approval/HTTP turns may finish in either order. Only old rows
 * without a reply link retain the legacy preceding-user fallback. */
export function assistantFollowUpUserIds(messages: readonly Message[]): Set<string> {
  const answered = new Set<string>();
  messages.forEach((message, index) => {
    const sourceId = replySourceId(messages, index);
    if (sourceId) answered.add(sourceId);
  });
  return answered;
}

/** Prompt-to-reply duration (ms) per assistant message id, measured from the
 * directing prompt to the reply's real completion time. Same reply-identity
 * rule as above, so concurrent turns are timed against their own prompt.
 * Rows missing either timestamp, or with an implausible span, get nothing. */
export function turnDurationsByAssistantId(messages: readonly Message[]): Map<string, number> {
  const promptAt = new Map<string, number>();
  for (const message of messages) {
    const at = message.role === "user" ? messageTimestampToEpochSeconds(message.timestamp) : null;
    if (message.id && at != null) promptAt.set(message.id, at);
  }
  const durations = new Map<string, number>();
  messages.forEach((message, index) => {
    const sourceId = replySourceId(messages, index);
    const start = sourceId ? promptAt.get(sourceId) : undefined;
    const end = messageTimestampToEpochSeconds(message.completedAt);
    if (!message.id || start == null || end == null) return;
    const ms = (end - start) * 1000;
    if (ms > 0 && ms < MAX_TURN_MS) durations.set(message.id, ms);
  });
  return durations;
}

const MAX_TURN_MS = 24 * 60 * 60 * 1000;

function replySourceId(messages: readonly Message[], index: number): string | undefined {
  const message = messages[index];
  if (message?.role !== "assistant") return undefined;
  // A local send notice is not a reply, even when it sits right after a prompt.
  if (message.localNotice) return message.replyToMessageId;
  const previous = messages[index - 1];
  return message.replyToMessageId || (previous?.role === "user" ? previous.id : undefined);
}
