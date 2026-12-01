import type { Message } from "../messageTypes";

/** Queued maintenance submissions own a later turn, not an interrupt segment. */
export function maintenanceQueuedMessage(message: Message): Message {
  return {
    ...message,
    interruptSourceMessageId: undefined,
    interruptContentOffset: undefined,
  };
}
