/**
 * The Playground lot on Campus (TASK-2190). A bot with an unopened artifact
 * for the user waits at the lot and walks back to its usual place once the
 * artifact is opened. Pure, so the placement and move rules are testable.
 */
import type { PlaygroundList } from "../../playground/api";
import { PLAYGROUND, type CampusMove, type PlaceId } from "./campusModel";

/** Unopened Playground artifacts: who sent them, and how many. */
export interface PlaygroundVisit {
  senders: ReadonlySet<string>;
  unopened: number;
}

/** Who has something unopened waiting for the user; null until the list loads. */
export function playgroundVisit(list: PlaygroundList | undefined): PlaygroundVisit | null {
  if (!list) return null;
  const unopened = list.items.filter((item) => item.status === "unopened");
  return { senders: new Set(unopened.map((item) => item.sender_bot_id)), unopened: unopened.length };
}

/** Where a bot is drawn: the lot while it has something waiting, else its usual place. */
export function placeWithPlayground(slug: string, usual: PlaceId, visit: PlaygroundVisit | null): PlaceId {
  return visit?.senders.has(slug) ? PLAYGROUND : usual;
}

/** Bots whose drawn place changes when the senders change; `home` is each bot's usual place. */
export function playgroundMoves(before: ReadonlySet<string>, after: ReadonlySet<string>, home: (slug: string) => PlaceId): CampusMove[] {
  const moves: CampusMove[] = [];
  for (const slug of after) if (!before.has(slug)) moves.push({ bot_id: slug, from: home(slug), to: PLAYGROUND, reason: "playground_sent" });
  for (const slug of before) if (!after.has(slug)) moves.push({ bot_id: slug, from: PLAYGROUND, to: home(slug), reason: "playground_opened" });
  return moves;
}
