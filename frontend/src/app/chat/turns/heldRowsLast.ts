import type { Message } from "../messageTypes";
import type { QueuedDelivery } from "./ordinaryQueuedDeliveries";

/**
 * TASK-3660: a send held for the bot's next turn hasn't been answered or
 * started, so it belongs below everything already on screen, the running turn
 * included. The transcript keeps the live reply as its last row, so a held
 * send left in the list sits between the running prompt and its reply, and a
 * long tool stream pushes it off-screen until it looks deleted. The list
 * renders `messages`; the held sends render after it, in their own order.
 */
export function splitHeldSends(
  messages: Message[], held: Record<string, QueuedDelivery>, botId: string,
): { messages: Message[]; heldTail: Message[] } {
  const isHeld = (message: Message) => {
    const entry = message.id ? held[message.id] : undefined;
    return !!entry && entry.botId === botId && message.role === "user";
  };
  if (!messages.some(isHeld)) return { messages, heldTail: EMPTY };
  return { messages: messages.filter((m) => !isHeld(m)), heldTail: messages.filter(isHeld) };
}

const EMPTY: Message[] = [];
