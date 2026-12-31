import { useMemo, useState } from "react";
import type { Message } from "../messageTypes";
import { splitHeldSends } from "./heldRowsLast";
import { queuedRuns } from "./queuedRuns";
import { useOrdinaryQueuedDeliveries } from "./ordinaryQueuedDeliveries";
import { useSendNowClicks } from "./sendNowClicks";
import type { StartingTurn } from "./startingQueuedTurns";

/** The transcript's rows, the messages waiting below them, which of those share
 *  a label (`all` includes the messages inside replies), and which row just
 *  left that queue. TASK-4269: until its reply shows, that one still counts as
 *  queue for following (viewport/followedEnd.ts), so starting moves nothing. */
export function useHeldRows(timeline: Message[], all: Message[], botId: string, inFlight: ReadonlySet<string>, starting: Record<string, StartingTurn>) {
  const held = useOrdinaryQueuedDeliveries((store) => store.messages);
  const clicked = useSendNowClicks((store) => store.clicks);
  const hidden = useOrdinaryQueuedDeliveries((store) => store.hidden);
  const rows = useMemo(() => {
    const split = splitHeldSends(timeline, held, botId, inFlight, starting);
    return { ...split, heldTail: split.heldTail.filter((message) => !hidden.has(message.id!)) };
  }, [timeline, held, hidden, botId, inFlight, starting]);
  const runs = useMemo(() => queuedRuns(all, rows.heldTail, held, botId, clicked), [all, rows.heldTail, held, botId, clicked]);
  const [waited, setWaited] = useState<ReadonlySet<string>>(() => new Set());
  if (rows.heldTail.some((message) => !waited.has(message.id!))) setWaited(new Set([...waited, ...rows.heldTail.map((message) => message.id!)]));
  const newest = rows.messages.at(-1)?.id;
  return { ...rows, runs, startedFromQueueId: newest && waited.has(newest) && inFlight.has(newest) ? newest : null };
}
