import { useChatStore, type Message } from "../useChatStore";
import { useOrdinaryQueuedDeliveries } from "../turns/ordinaryQueuedDeliveries";
import { useQueuedSteers } from "../turns/queuedSteers";
import { sendsStarting } from "../stream/optimisticReply";

export interface RowsNotInRead {
  /** Reached the screen after the read was asked for. */
  arrived: (message: Message) => boolean;
  /** The user's own message, not known to be saved when the read was asked for. */
  isPendingLocal: (message: Message) => boolean;
}

/**
 * TASK-4870: a history read answers for the moment it was asked, so a row it
 * lacks is stale only if it was on screen, and saved, by then. Call this as the
 * read starts; the answers hold for that read alone.
 */
export function rowsNotInRead(botId: string, streamedPrompts: () => string[]): RowsNotInRead {
  const onScreen = new Set(useChatStore.getState().getBotState(botId).messages.map((message) => message.id));
  const unsaved = new Set([...streamedPrompts(), ...sendsStarting(botId)]);
  for (const [id, steer] of Object.entries(useQueuedSteers.getState().messages)) {
    // "uncertain" got no answer: it may never be saved, and is not sent again.
    if (steer.botId === botId && (steer.state === "sending" || steer.state === "uncertain")) unsaved.add(id);
  }
  return {
    arrived: ({ id }) => !!id && !onScreen.has(id),
    // The stream list trails a send by one render, so it is read again here.
    isPendingLocal: ({ id, role }) => role === "user" && !!id && (unsaved.has(id) || streamedPrompts().includes(id)
      || useOrdinaryQueuedDeliveries.getState().messages[id]?.botId === botId),
  };
}
