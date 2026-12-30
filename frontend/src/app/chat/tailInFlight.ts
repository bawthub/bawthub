import { isLiveVoiceLine } from "./narrator/narratorLine";
import type { Message } from "./messageTypes";

/** Keep the newest active reply in the flow tail even when another bot sends a
 * message before it finishes. Older concurrent replies stay by their prompts. */
export function tailInFlightIndex(
  messages: readonly Message[],
  activeUserMessageIds: ReadonlySet<string>,
  answeredUserMessageIds: ReadonlySet<string>,
): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === "user" && message.id &&
      activeUserMessageIds.has(message.id) && !answeredUserMessageIds.has(message.id)) {
      return index;
    }
  }
  // Preserve the legacy last-user candidate during the brief window before
  // the stream/pending marker is registered (InFlightBubble self-hides if idle).
  // A line said to the live call voice gets no bot reply, so no slot (TASK-4692).
  const last = messages[messages.length - 1];
  return last?.role === "user" && !isLiveVoiceLine(last.id) && !answeredUserMessageIds.has(last.id ?? "")
    ? messages.length - 1 : -1;
}
