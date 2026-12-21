/**
 * TASK-3631: the card a Playground artifact belongs to. An artifact sent
 * with a task carries `task_id`; one sent without gets the card whose
 * spec_artifacts or check_links name it (the newest such card), derived on
 * read and never stored.
 */
import { prisma } from "./prisma";

const PG_ID = /pg_[0-9A-Za-z]+/g;

type Row = { shortId: string; refs: string };

/** `{ artifactId: TASK-N }` for the ids a card's spec or check links name. */
export async function cardsNaming(ids: string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id) => /^pg_[0-9A-Za-z]+$/.test(id)))];
  const found = new Map<string, string>();
  if (!wanted.length) return found;
  const patterns = wanted.map((id) => `%${id}%`);
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT "shortId", "specArtifacts"::text || ' ' || "checkLinks"::text AS refs
    FROM "AgentTask"
    WHERE "specArtifacts"::text LIKE ANY(${patterns}::text[]) OR "checkLinks"::text LIKE ANY(${patterns}::text[])
    ORDER BY "updatedAt" DESC
    LIMIT 200`;
  for (const row of rows) {
    for (const id of row.refs.match(PG_ID) ?? []) {
      if (wanted.includes(id) && !found.has(id)) found.set(id, row.shortId);
    }
  }
  return found;
}

type Artifact = { id?: unknown; task_id?: unknown };

/** Fill `task_id` on artifacts sent without one; a lookup failure leaves them as they are. */
export async function withCards(artifacts: Artifact[]): Promise<void> {
  const missing = artifacts.filter((a) => typeof a?.id === "string" && !a.task_id);
  if (!missing.length) return;
  try {
    const cards = await cardsNaming(missing.map((a) => a.id as string));
    for (const a of missing) a.task_id = cards.get(a.id as string) ?? null;
  } catch (error) {
    console.error("[api/playground cards]", error instanceof Error ? error.name : "unknown");
  }
}
