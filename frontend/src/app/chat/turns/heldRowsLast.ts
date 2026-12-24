import type { Message } from "../messageTypes";
import type { QueuedDelivery } from "./ordinaryQueuedDeliveries";

/**
 * TASK-3660: a send held for the bot's next turn hasn't been answered or
 * started, so it belongs below everything already on screen, the running turn
 * included. The transcript keeps the live reply as its last row, so a held
 * send left in the list sits between the running prompt and its reply, and a
 * long tool stream pushes it off-screen until it looks deleted. The list
 * renders `messages`; the held sends render after it, in their own order.
 *
 * TASK-3743: a queued send in `inFlight` is starting now, not held, so its row
 * stays put. Moving it out and back made it vanish for a moment on every send.
 *
 * TASK-4004: messages from bots and the system wait here too, except one
 * going into the running turn, which already has its place inside that turn.
 */
export function splitHeldSends(
  messages: Message[], held: Record<string, QueuedDelivery>, botId: string,
  inFlight: ReadonlySet<string>,
): { messages: Message[]; heldTail: Message[] } {
  const isHeld = (message: Message) => {
    const entry = message.id ? held[message.id] : undefined;
    return !!entry && !entry.steering && entry.botId === botId && !inFlight.has(message.id!) && message.role === "user";
  };
  if (!messages.some(isHeld)) return { messages, heldTail: EMPTY };
  return { messages: messages.filter((m) => !isHeld(m)), heldTail: messages.filter(isHeld) };
}

const EMPTY: Message[] = [];
