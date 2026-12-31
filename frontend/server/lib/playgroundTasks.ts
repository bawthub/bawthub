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
import type { Context } from "hono";
import { cardStateOf, namesArtifact } from "@/lib/playgroundCardState";
import { readSpecArtifacts, type SpecArtifact } from "@/lib/taskSpecArtifacts";
import { resolveActor, type Actor } from "./agentActivity";
import { requestUser } from "./identity/requestUser";
import { llmFetch, logLlmFailure } from "./llmFetch";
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

type CardStanding = { status: string; specArtifacts?: unknown; checkLinks?: unknown };

/**
 * The artifacts a card write may have approved: a design spec it added, moved
 * to another revision or `named` again, and any the card asked about until
 * this write. Naming one again is safe: an approval already recorded changes nothing.
 */
export function settledBy(before: CardStanding | null, after: CardStanding, named: readonly SpecArtifact[] = []): string[] {
  const known = new Set(readSpecArtifacts(before?.specArtifacts).map((spec) => `${spec.id}@${spec.revision}`));
  const attached = readSpecArtifacts(after.specArtifacts)
    .filter((spec) => spec.revision && (!known.has(`${spec.id}@${spec.revision}`) || named.some((n) => n.id === spec.id)))
    .map((spec) => spec.id);
  const asked = (JSON.stringify(before?.checkLinks ?? null).match(/pg_[0-9A-Za-z]+/g) ?? [])
    .filter((id) => before && cardStateOf(id, before) === "needs_you" && cardStateOf(id, after) !== "needs_you");
  return [...new Set([...attached, ...asked])];
}

/** Who an approval is recorded as: `user`, the bot's slug, or undefined for the system or an unknown caller. */
export function approverOf(actor: Actor): string | undefined {
  if (!actor.actorId) return undefined;
  return actor.actorType === "user" ? "user" : actor.actorType === "bot" ? actor.actorId : undefined;
}

/**
 * The approval to record for one revision (TASK-4946): the user's when a card
 * says the yes was theirs, which also corrects one recorded as a bot's; else
 * that of whoever made the write.
 */
export function approvalFor(id: string, revision: number, cards: CardRow[], by: string | undefined) {
  const theirs = cards.some((card) => readSpecArtifacts(card.specArtifacts)
    .some((spec) => spec.id === id && spec.revision === revision && spec.approved_by === "user"));
  return theirs ? { revision, approved_by: "user", correct: true } : { revision, ...(by && { approved_by: by }) };
}

/**
 * TASK-4547: a yes given in chat or on a call reaches the Playground as a
 * design spec. Record it the way pressing Approve does, so llm-bawt archives
 * the artifact by the same rules. The card is already saved, so a failure
 * never reaches the writer: it is tried again, long enough to outlast a restart.
 */
export async function recordSpecApprovals(
  c: Context, before: CardStanding | null, after: CardStanding, named?: readonly SpecArtifact[],
): Promise<void> {
  await approveSpecs(c, settledBy(before, after, named), approverOf(resolveActor(c)), [...approvalRetryMs]);
}

export const approvalRetryMs = [5_000, 30_000, 120_000, 600_000];

/** Reads the cards afresh each time, so a retry never approves what a card has since asked about. */
async function approveSpecs(c: Context, ids: string[], by: string | undefined, retries: number[]): Promise<void> {
  if (!ids.length) return;
  let failed = false;
  try {
    const cards = await cardsFor(ids, []);
    const user = requestUser(c);
    for (const id of ids) {
      const artifact: Artifact = { id };
      applyCards(artifact, cards);
      for (const revision of (artifact.approved_revisions ?? []) as number[]) {
        const response = await llmFetch(c, `/v1/playground/${id}/approve${user ? `?${new URLSearchParams({ user })}` : ""}`, {
          method: "POST", timeoutMs: 5_000, headers: { "Content-Type": "application/json" }, body: JSON.stringify(approvalFor(id, revision, cards, by)),
        });
        if (response.ok) continue;
        console.warn(`[playground] spec approval of ${id} v${revision} not recorded: ${response.status}`);
        failed ||= response.status >= 500;
      }
    }
  } catch (error) {
    logLlmFailure(c, error);
    failed = true;
  }
  const [wait, ...later] = retries;
  if (failed && wait !== undefined) setTimeout(() => void approveSpecs(c, ids, by, later), wait).unref();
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
