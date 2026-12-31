import type { Message } from "./useChatStore";
import { toEpochSeconds } from "@/lib/dates";
import { isLiveVoiceLine } from "./narrator/narratorLine";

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

/** Every message id the chat needs tool cards for: the loaded rows, plus the
 * prompts loaded replies answer. A reply's cards are kept under its prompt,
 * which can sit on an older page than the reply (TASK-4863). */
export function toolHostIds(messages: readonly ReplyRow[]): Set<string> {
  const ids = new Set<string>();
  messages.forEach((message, index) => {
    if (message.id) ids.add(message.id);
    const sourceId = replySourceId(messages, index);
    if (sourceId) ids.add(sourceId);
  });
  return ids;
}

/** Prompt-to-reply duration (ms) per assistant message id, measured from the
 * directing prompt to the reply's real completion time. Same reply-identity
 * rule as above, so concurrent turns are timed against their own prompt.
 * Rows missing either timestamp, or with an implausible span, get nothing. */
export function turnDurationsByAssistantId(messages: readonly Message[]): Map<string, number> {
  const promptAt = new Map<string, number>();
  for (const message of messages) {
    const at = message.role === "user" ? toEpochSeconds(message.timestamp) : null;
    if (message.id && at != null) promptAt.set(message.id, at);
  }
  const durations = new Map<string, number>();
  messages.forEach((message, index) => {
    const sourceId = replySourceId(messages, index);
    const start = sourceId ? promptAt.get(sourceId) : undefined;
    const end = toEpochSeconds(message.completedAt);
    if (!message.id || start == null || end == null) return;
    const ms = (end - start) * 1000;
    if (ms > 0 && ms < MAX_TURN_MS) durations.set(message.id, ms);
  });
  return durations;
}

const MAX_TURN_MS = 24 * 60 * 60 * 1000;

interface ReplyRow { role: string; id?: string; replyToMessageId?: string; localNotice?: boolean }

/** The prompt an assistant row answers. A linked row says so itself; an old row
 * without a link answers the prompt right above it. A local send notice and a
 * line Narrator said on a call (`lv-` id) answer no turn, wherever they sit. */
export function replySourceId(messages: readonly ReplyRow[], index: number): string | undefined {
  const message = messages[index];
  if (message?.role !== "assistant") return undefined;
  if (message.replyToMessageId) return message.replyToMessageId;
  if (message.localNotice || isLiveVoiceLine(message.id)) return undefined;
  const previous = messages[index - 1];
  return previous?.role === "user" ? previous.id : undefined;
}
