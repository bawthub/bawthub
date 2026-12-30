/**
 * TASK-4685: the coordinator of a card, the bot that checks its finished work.
 *
 * Optional. A bot that holds the `coordinate` capability and hands a card to
 * another bot becomes its coordinator unless one is named; a write can name or
 * clear one. A card that reaches REVIEW without one gets one from llm-bawt's
 * chain check (task_chain/review_notice.py), which also sends the notice, so
 * every way into REVIEW is covered in one place.
 */
import type { Actor } from "./agentActivity";
import { fetchHolders, type AvailableBot } from "./monitorWakes";

export const COORDINATE = "coordinate";

type Holders = (capability: string) => Promise<AvailableBot[]>;

/** What a write asks for: `named` undefined = not said, null = none. */
export interface CoordinatorRequest {
  named?: string | null;
  /** The coordinator that assigned the card in this write; used only when the card has none. */
  assigner?: string;
}

export type CoordinatorRequestResult = { ok: true; request: CoordinatorRequest } | { ok: false; status: 400 | 503; error: string };

/**
 * The coordinator a request names, checked against who holds the capability,
 * else the bot assigning the card when it holds it. Read before the write's
 * transaction: llm-bawt owns the tags. A default that can't be looked up is
 * skipped; a named bot that can't be is refused.
 */
export async function requestedCoordinator(
  actor: Actor,
  named: string | null | undefined,
  /** The bot this write assigns the card to, when it changes hands. */
  assignedTo: string | null | undefined,
  current: string | null,
  holders: Holders = fetchHolders,
): Promise<CoordinatorRequestResult> {
  if (named === null) return { ok: true, request: { named } };
  if (named !== undefined) {
    const slug = named.trim().toLowerCase();
    if (slug === current) return { ok: true, request: { named: slug } };
    let found: AvailableBot[];
    try {
      found = await holders(COORDINATE);
    } catch {
      return { ok: false, status: 503, error: "Couldn't check which bots can coordinate; try again" };
    }
    if (found.some((bot) => bot.slug === slug)) return { ok: true, request: { named: slug } };
    return { ok: false, status: 400, error: `coordinatorBotId must be a bot that can coordinate: ${found.map((bot) => bot.slug).join(", ") || "none available"}` };
  }
  const assigner = actor.actorType === "bot" ? actor.actorId : null;
  if (!assigner || !assignedTo || assignedTo === assigner || (current && current !== assignedTo)) return { ok: true, request: {} };
  try {
    return { ok: true, request: (await holders(COORDINATE)).some((bot) => bot.slug === assigner) ? { assigner } : {} };
  } catch (err) {
    console.warn("[task-coordinator] assigner's capability not checked; no coordinator set", { assigner, err });
    return { ok: true, request: {} };
  }
}

export type CoordinatorResult = { ok: true; coordinatorBotId: string | null | undefined } | { ok: false; error: string };

/**
 * The coordinator a write must store, decided on the locked row; undefined =
 * unchanged. Nobody checks their own work, and a card in REVIEW keeps someone
 * to check it.
 */
export function resolveCoordinator(
  current: string | null,
  /** The card's bot and status once this write is done. */
  after: { agentBotId: string | null; status: string },
  { named, assigner }: CoordinatorRequest,
): CoordinatorResult {
  if (named !== undefined) {
    if (named && named === after.agentBotId) {
      return { ok: false, error: `${named} does the work on this card, so another bot has to coordinate it` };
    }
    if (named === null && current && current !== after.agentBotId && after.status === "REVIEW") {
      return { ok: false, error: "A card in REVIEW needs its coordinator; name another one instead of clearing it" };
    }
    return { ok: true, coordinatorBotId: named };
  }
  const kept = current !== after.agentBotId ? current : null;
  const next = kept ?? (assigner && assigner !== after.agentBotId ? assigner : null);
  return { ok: true, coordinatorBotId: next === current ? undefined : next };
}
