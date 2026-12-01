import type { Message } from "./messageTypes";

/**
 * TASK-1501: the one message that may read live account quota: the newest
 * assistant turn, and only when the loaded window really is the conversation
 * tail. A historical window with newer history beyond it has no live turn;
 * every footer there shows its stored reading. Returns -1 for none.
 */
export function liveQuotaIndex(messages: readonly Pick<Message, "role">[], hasMoreNewer: boolean): number {
  if (hasMoreNewer) return -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant") return index;
  }
  return -1;
}
