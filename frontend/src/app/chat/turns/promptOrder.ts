import { parseTimestamp } from "../history/messageMerge";
import type { Message } from "../messageTypes";

/**
 * TASK-4100: where a prompt belongs once its turn starts. One that waited while
 * another turn ran is stored when its own turn starts, below that turn's
 * prompt and reply; the page had placed it at its send time, above them.
 *
 * Returns the time to move it to, or null when nothing came in between and it
 * keeps its place.
 */
export function movedPromptTimestamp(
  messages: readonly Message[], prompt: Message, startedAt: number | null | undefined,
): number | null {
  const sentAt = prompt.timestamp == null ? null : parseTimestamp(prompt.timestamp);
  if (!startedAt || sentAt === null || startedAt <= sentAt) return null;
  const passed = messages.some((message) => {
    if (message.id === prompt.id || message.timestamp == null) return false;
    const at = parseTimestamp(message.timestamp);
    return at !== null && at > sentAt && at <= startedAt;
  });
  return passed ? startedAt : null;
}
