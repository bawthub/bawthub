/**
 * TASK-3631: the card a Playground artifact belongs to. An artifact sent
 * with a task carries `task_id`; one sent without gets the card whose
 * spec_artifacts or check_links name it (the newest such card), derived on
 * read and never stored.
 *
 * TASK-4484: the cards also say where the artifact stands. Attached to a card
 * as its design spec, that exact revision is approved, the same as pressing
 * Approve; `card_state` says whether a card still asks the user about it.
 */
import { cardStateOf, namesArtifact } from "@/lib/playgroundCardState";
import { prisma } from "./prisma";

const ID = /^pg_[0-9A-Za-z]+$/;

export type CardRow = { shortId: string; status: string; specArtifacts: unknown; checkLinks: unknown };
type Artifact = { id?: unknown; task_id?: unknown; approved_revisions?: unknown; card_state?: unknown };

/** The cards that name one of these artifacts or own one, newest change first. */
async function cardsFor(ids: string[], taskIds: string[]): Promise<CardRow[]> {
  const patterns = ids.map((id) => `%${id}%`);
  return prisma.$queryRaw<CardRow[]>`
    SELECT "shortId", "status"::text AS status, "specArtifacts", "checkLinks"
    FROM "AgentTask"
    WHERE "shortId" = ANY(${taskIds}::text[])
      OR "specArtifacts"::text LIKE ANY(${patterns}::text[]) OR "checkLinks"::text LIKE ANY(${patterns}::text[])
    ORDER BY "updatedAt" DESC`;
}

/** Fill in one artifact from the cards (newest first) that own or name it. */
export function applyCards(artifact: Artifact, cards: CardRow[]): void {
  const id = artifact.id as string;
  artifact.task_id ||= cards.find((card) => namesArtifact(card.specArtifacts, id) || namesArtifact(card.checkLinks, id))?.shortId ?? null;

  const asking = cards.some((card) => cardStateOf(id, card) === "needs_you");
  const own = cards.find((card) => card.shortId === artifact.task_id);
  artifact.card_state = asking ? "needs_you" : own ? cardStateOf(id, own) : null;

  // A draft can be attached while its card still asks about it; that isn't a yes.
  if (asking) return;
  const specs = cards.flatMap((card) => Array.isArray(card.specArtifacts) ? card.specArtifacts : [])
    .filter((spec) => spec?.id === id && Number.isInteger(spec.revision)).map((spec) => spec.revision as number);
  const recorded = Array.isArray(artifact.approved_revisions) ? artifact.approved_revisions as number[] : [];
  artifact.approved_revisions = [...new Set([...recorded, ...specs])];
}

/** Fill in every artifact from its cards; a lookup failure leaves them as they are. */
export async function withCards(artifacts: Artifact[]): Promise<void> {
  const known = artifacts.filter((a) => typeof a?.id === "string" && ID.test(a.id));
  if (!known.length) return;
  try {
    const cards = await cardsFor(known.map((a) => a.id as string),
      [...new Set(known.map((a) => a.task_id).filter((id): id is string => typeof id === "string" && !!id))]);
    for (const artifact of known) applyCards(artifact, cards);
  } catch (error) {
    console.error("[api/playground cards]", error instanceof Error ? error.name : "unknown");
  }
}
