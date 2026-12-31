import { useMemo } from "react";
import type { Message } from "../messageTypes";
import { drawsNoBubble } from "../turns/queuedRuns";
import { useOrdinaryQueuedDeliveries, type QueuedDelivery } from "../turns/ordinaryQueuedDeliveries";

export interface DockedMessage { message: Message; entry: QueuedDelivery }

export interface DockedMessages {
  /** The dock's rows, next to be delivered first. */
  rows: DockedMessage[];
  /** The chat without the messages that wait in the dock. */
  transcript: Message[];
}

const NONE: DockedMessage[] = [];

/**
 * TASK-5029: messages from other bots and the system wait in a dock above the
 * composer, not in the chat; the user's own stay in the chat, also those sent
 * from outside it (Message bots, Repos). Who sent it is the delivery's own record
 * (`fromOther` and its author), never its text. One comes to the chat once the
 * bot takes it. A hidden one waits in neither place.
 */
export function dockedMessages(
  messages: Message[], held: Record<string, QueuedDelivery>, hidden: ReadonlySet<string>,
  botId: string, inFlight: ReadonlySet<string>,
): DockedMessages {
  const entryOf = ({ id }: Message) => id && held[id]?.botId === botId ? held[id] : undefined;
  // `inFlight` guesses who an idle bot takes next, and after a reload it can miss
  // one (hidden, say). Only the first in line goes, so no row comes out and back.
  const first = messages.find((message) => {
    const entry = entryOf(message);
    return !!entry && !entry.steering && (entry.state === "queued" || entry.state === "cancelling");
  });
  const waits = (message: Message) => !!entryOf(message)?.fromOther && message.author?.entityType !== "user" && !(message === first && inFlight.has(message.id!));
  if (!messages.some(waits)) return { rows: NONE, transcript: messages };
  const rows = messages.filter((message) => waits(message) && !hidden.has(message.id!) && !drawsNoBubble(message))
    .map((message) => ({ message, entry: held[message.id!] }));
  return {
    // The running turn takes its own at the next step, before the queue moves.
    rows: [...rows.filter(({ entry }) => entry.steering), ...rows.filter(({ entry }) => !entry.steering)],
    transcript: messages.filter((message) => !waits(message)),
  };
}

export function useDockedMessages(messages: Message[], botId: string, inFlight: ReadonlySet<string>): DockedMessages {
  const held = useOrdinaryQueuedDeliveries((store) => store.messages);
  const hidden = useOrdinaryQueuedDeliveries((store) => store.hidden);
  return useMemo(() => dockedMessages(messages, held, hidden, botId, inFlight), [messages, held, hidden, botId, inFlight]);
}
