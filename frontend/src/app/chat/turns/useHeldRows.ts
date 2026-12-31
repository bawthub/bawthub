import { useMemo, useState } from "react";
import type { Message } from "../messageTypes";
import { splitHeldSends } from "./heldRowsLast";
import { waitingMessages } from "./queuedRuns";
import { useOrdinaryQueuedDeliveries } from "./ordinaryQueuedDeliveries";
import type { StartingTurn } from "./startingQueuedTurns";

/** The transcript's rows, the messages waiting below them, which of those
 *  still wait, and which row just left that queue. TASK-4269: until its reply
 *  shows, that one still counts as queue for following
 *  (viewport/followedEnd.ts), so starting moves nothing. */
export function useHeldRows(timeline: Message[], botId: string, inFlight: ReadonlySet<string>, starting: Record<string, StartingTurn>) {
  const held = useOrdinaryQueuedDeliveries((store) => store.messages);
  const rows = useMemo(() => splitHeldSends(timeline, held, botId, inFlight, starting), [timeline, held, botId, inFlight, starting]);
  const waiting = useMemo(() => waitingMessages(rows.heldTail, held), [rows.heldTail, held]);
  const [waited, setWaited] = useState<ReadonlySet<string>>(() => new Set());
  if (rows.heldTail.some((message) => !waited.has(message.id!))) setWaited(new Set([...waited, ...rows.heldTail.map((message) => message.id!)]));
  const newest = rows.messages.at(-1)?.id;
  return { ...rows, waiting, startedFromQueueId: newest && waited.has(newest) && inFlight.has(newest) ? newest : null };
}
