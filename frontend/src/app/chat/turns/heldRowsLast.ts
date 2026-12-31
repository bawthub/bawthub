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
 * TASK-4269: a starting row goes last in the list, where it was waiting. Until
 * turn_start re-times it, its own time is when it was queued, which can be
 * before the turn that just ended.
 *
 * TASK-5029: messages from bots and the system wait in the queue dock instead
 * (queueDock/dockedMessages.ts), so `messages` never has one that waits. The
 * user's own going into the running turn already has its place inside that turn.
 */
export function splitHeldSends(
  messages: Message[], held: Record<string, QueuedDelivery>, botId: string,
  inFlight: ReadonlySet<string>, starting: Record<string, unknown> = {},
): { messages: Message[]; heldTail: Message[] } {
  const isHeld = (message: Message) => {
    const entry = message.id ? held[message.id] : undefined;
    return !!entry && !entry.steering && entry.botId === botId && !inFlight.has(message.id!) && message.role === "user";
  };
  const heldTail = messages.some(isHeld) ? messages.filter(isHeld) : EMPTY;
  const list = heldTail.length ? messages.filter((m) => !isHeld(m)) : messages;
  const isStarting = (message: Message) => message.role === "user" && !!message.id && message.id in starting && inFlight.has(message.id);
  const first = list.findIndex(isStarting);
  if (first < 0 || list.slice(first).every(isStarting)) return { messages: list, heldTail };
  return { messages: [...list.filter((m) => !isStarting(m)), ...list.filter(isStarting)], heldTail };
}

const EMPTY: Message[] = [];
