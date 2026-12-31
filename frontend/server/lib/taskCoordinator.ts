/**
 * TASK-4685, TASK-4811: the coordinator of a card, the bot that checks its
 * finished work.
 *
 * A write can name one. Otherwise a card gets one when a bot is given it: of
 * the bots holding the `coordinate` capability, the one coordinating the fewest
 * unfinished cards, and between equals the one given a card least recently. Who
 * assigns the card makes no difference. Once set it stays, unless it can no
 * longer coordinate or is given the work itself. A card left without one (the
 * bots couldn't be read, or its coordinator was deleted) is found by
 * llm-bawt's chain check, which asks for "automatic" (null) here, so this is
 * the only place one is picked.
 *
 * Nobody checks their own work. Where the worker is the only bot that can
 * coordinate (an install with one bot), naming it means the same as automatic
 * (TASK-4928): the card has no coordinator, and the chain check leaves its
 * finished work to the user.
 */
import { Prisma } from "@prisma/client";
import { TASK_STATUS_INFO, type TaskStatus } from "@/lib/taskStatuses";
import { fetchHolders, type AvailableBot } from "./monitorWakes";

export const COORDINATE = "coordinate";

type Holders = (capability: string) => Promise<AvailableBot[]>;

/** What a write asks for. */
export interface CoordinatorRequest {
  /** The bot to set; null = pick another one now; undefined = not said. */
  named?: string | null;
  /** Every bot that can coordinate; absent = this write picks nobody. */
  holders?: string[];
}

export type CoordinatorRequestResult = { ok: true; request: CoordinatorRequest } | { ok: false; status: 400 | 503; error: string };

const isOpen = (status: string) => TASK_STATUS_INFO[status as TaskStatus]?.group === "open";
/** The statuses whose assigned cards count as a coordinator's load: work under way or to check, not parked. */
const LOAD_STATUSES: TaskStatus[] = ["QUEUED", "IN_PROGRESS", "WAITING", "REVIEW"];

/**
 * The coordinator a request names, checked against who holds the capability,
 * and the bots to pick from when it names none. Read before the write's
 * transaction: llm-bawt owns the tags. A pick nobody asked for is skipped when
 * they can't be read; a request about the coordinator is refused.
 */
export async function requestedCoordinator(
  named: string | null | undefined,
  /** Whether this write gives the card to a bot or moves its status. */
  mayPick: boolean,
  current: string | null,
  holders: Holders = fetchHolders,
): Promise<CoordinatorRequestResult> {
  const slug = named?.trim().toLowerCase();
  const kept = Boolean(slug) && slug === current;
  if (kept && !mayPick) return { ok: true, request: { named: slug } };
  if (named === undefined && !mayPick) return { ok: true, request: {} };
  let able: string[];
  try {
    able = (await holders(COORDINATE)).map((bot) => bot.slug);
  } catch (err) {
    if (kept) return { ok: true, request: { named: slug } };
    if (named !== undefined) return { ok: false, status: 503, error: "Couldn't check which bots can coordinate; try again" };
    console.warn("[task-coordinator] bots that can coordinate not read; the chain check picks one later", err);
    return { ok: true, request: {} };
  }
  if (slug === undefined) return { ok: true, request: { ...(named === null && { named }), holders: able } };
  if (kept || able.includes(slug)) {
    // The write must know when there is no other bot to name.
    const alone = able.every((bot) => bot === slug);
    return { ok: true, request: { named: slug, ...(alone && { holders: able }) } };
  }
  return { ok: false, status: 400, error: `coordinatorBotId must be a bot that can coordinate: ${able.join(", ") || "none available"}` };
}

/** Advisory-lock key for picking coordinators. */
const PICK_LOCK = [4811, 1] as const;

/**
 * The bots a write may pick from, best first; undefined when it picks nobody.
 * Holds the pick lock until the transaction ends, so the next pick counts this
 * one. Call it before the write's row and short-ID locks (after the focus
 * lock): those are held while waiting for nothing else.
 */
export async function rankCoordinators(
  tx: Prisma.TransactionClient,
  { holders }: CoordinatorRequest,
  /** The card being written, which is not part of anyone's load. */
  taskId: string | null,
): Promise<string[] | undefined> {
  if (!holders || holders.length < 2) return holders;
  await tx.$queryRaw`SELECT true AS locked FROM pg_advisory_xact_lock(${PICK_LOCK[0]}::int, ${PICK_LOCK[1]}::int)`;
  const rows = await tx.$queryRaw<Array<{ slug: string }>>`
    SELECT h.slug FROM unnest(${holders}::text[]) AS h(slug)
    LEFT JOIN "AgentTask" t ON t."coordinatorBotId" = h.slug
    GROUP BY h.slug
    ORDER BY count(t."id") FILTER (
        WHERE t."agentBotId" IS NOT NULL AND t."status"::text IN (${Prisma.join(LOAD_STATUSES)}) AND t."id" IS DISTINCT FROM ${taskId}),
      max(t."coordinatorSetAt") NULLS FIRST, h.slug`;
  return rows.map((row) => row.slug);
}

export type CoordinatorResult = { ok: true; coordinatorBotId: string | null | undefined } | { ok: false; error: string };

/**
 * The coordinator a write must store, decided on the locked row; undefined =
 * unchanged. Nobody checks their own work.
 */
export function resolveCoordinator(
  current: string | null,
  /** The card's bot and status once this write is done. */
  after: { agentBotId: string | null; status: string },
  named: string | null | undefined,
  /** rankCoordinators' answer. */
  ranked: readonly string[] | undefined,
): CoordinatorResult {
  if (named && named === after.agentBotId && ranked?.every((slug) => slug === named)) named = null;
  if (named) {
    return named === after.agentBotId
      ? { ok: false, error: `${named} does the work on this card, so another bot has to coordinate it` }
      : { ok: true, coordinatorBotId: named === current ? undefined : named };
  }
  const usable = named !== null && current !== after.agentBotId ? current : null;
  let next = usable;
  if (ranked && after.agentBotId && isOpen(after.status) && !(usable && ranked.includes(usable))) {
    next = ranked.find((slug) => slug !== after.agentBotId) ?? null;
  }
  return { ok: true, coordinatorBotId: next === current ? undefined : next };
}
