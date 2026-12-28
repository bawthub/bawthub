/**
 * TASK-4564: a bot's ID changed, so BawtHub's own rows follow it.
 *
 * llm-bawt asks for this around its own change, and may repeat it (routes/renamed-bot.ts).
 * Every bot-naming column (BOT_COLUMNS, which a test keeps complete) moves,
 * history included: it is the same bot under a new ID. Raw updates, because
 * nothing about a card or project changed: its "updated" time must not.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { timelineRangePrefKey } from "@/lib/prefKeys";
import { BOT_NAMING_PREF_KEYS, renamedPreferences } from "@/lib/renamedBotPreferences";
import { BOT_COLUMNS } from "./deletedBotRows";
import { announceTaskChange } from "./taskWrites/announce";
import { publishProjectChanged } from "./taskWrites/publish";
import { renameCardBot } from "./taskWrites/rows";

type Tx = Prisma.TransactionClient;
export type RenamedBotCounts = Record<string, number>;

/** The column saying what kind of actor an ID column holds; a person can have a bot's old ID as theirs. */
const ACTOR_TYPE: Readonly<Record<string, string>> = { actorId: "actorType", resolvedByActorId: "resolvedByActorType" };

/**
 * Unique keys holding a bot ID, with their other columns. A row already under
 * the new ID is left over from a bot that no longer exists: a workspace or
 * session gives way, and a review (history) keeps both by leaving the old ID.
 */
const UNIQUE_WITH: Readonly<Record<string, readonly string[]>> = {
  "ManagedWorkspace.ownerBotId": ["repoId"],
  "BotInspectionSession.botId": ["ownerId"],
};
const REVIEW_KEY = ["taskId", "actorType", "idempotencyKey"] as const;

/** Keys of an activity's `meta` that hold a bot ID. */
const META_KEYS = ["botId", "authorBotId", "owner", "escalated_to"];

const quoted = (name: string) => Prisma.raw(`"${name}"`);
const sameKey = (columns: readonly string[]) => Prisma.join(
  columns.map((c) => Prisma.sql`stale.${quoted(c)} = moving.${quoted(c)}`), " AND ");

async function moveColumn(tx: Tx, column: string, from: string, to: string): Promise<number> {
  const [model, field] = column.split(".");
  const [table, name] = [quoted(model), quoted(field)];
  // An install that never enabled inspection may not have this table.
  const [{ present }] = await tx.$queryRaw<{ present: boolean }[]>`
    SELECT to_regclass(${`"${model}"`}) IS NOT NULL AS present`;
  if (!present) return 0;
  const unique = UNIQUE_WITH[column];
  if (unique) await tx.$executeRaw`
    DELETE FROM ${table} stale USING ${table} moving
    WHERE stale.${name} = ${to} AND moving.${name} = ${from} AND ${sameKey(unique)}`;
  const only = [Prisma.sql`moving.${name} = ${from}`];
  if (ACTOR_TYPE[field]) only.push(Prisma.sql`moving.${quoted(ACTOR_TYPE[field])} = 'bot'`);
  if (column === "AgentTaskReview.actorId") only.push(Prisma.sql`NOT EXISTS (
    SELECT 1 FROM ${table} stale WHERE stale.${name} = ${to} AND ${sameKey(REVIEW_KEY)})`);
  return tx.$executeRaw`UPDATE ${table} moving SET ${name} = ${to} WHERE ${Prisma.join(only, " AND ")}`;
}

/** Bot IDs inside JSON: a monitor's unsent wake, and what the card timeline says. */
async function moveJson(tx: Tx, from: string, to: string): Promise<RenamedBotCounts> {
  return {
    "MonitorEpisode.wakePending": await tx.$executeRaw`
      UPDATE "MonitorEpisode" SET "wakePending" = jsonb_set("wakePending", '{botId}', to_jsonb(${to}::text))
      WHERE "wakePending"->>'botId' = ${from}`,
    "AgentActivity.meta": await tx.$executeRaw`
      UPDATE "AgentActivity" a SET meta = a.meta || named.renamed
      FROM (
        SELECT id, jsonb_object_agg(key, to_jsonb(${to}::text)) AS renamed
        FROM "AgentActivity", jsonb_each_text(CASE WHEN jsonb_typeof(meta) = 'object' THEN meta ELSE '{}' END)
        WHERE value = ${from} AND (key = ANY(${META_KEYS}) OR (key = 'from' AND type = 'task.assigned'))
        GROUP BY id
      ) named WHERE named.id = a.id`,
  };
}

async function movePreferences(tx: Tx, from: string, to: string): Promise<number> {
  const range = timelineRangePrefKey(from);
  const rows = await tx.$queryRaw<{ entityId: string; key: string; value: string }[]>`
    SELECT "entityId", key, value FROM "UserPreference"
    WHERE (key = ANY(${[...BOT_NAMING_PREF_KEYS]}) AND strpos(value, ${from}) > 0) OR key = ${range}
    ORDER BY "entityId", key FOR UPDATE`;
  let moved = 0;
  for (const { entityId, key, value: saved } of rows) {
    let value: unknown;
    // An older save can be the bare ID rather than JSON.
    try { value = JSON.parse(saved); } catch { value = saved; }
    for (const [name, next] of Object.entries(renamedPreferences({ [key]: value }, from, to))) {
      if (next === undefined) await tx.userPreference.delete({ where: { entityId_key: { entityId, key: name } } });
      else await tx.userPreference.upsert({
        where: { entityId_key: { entityId, key: name } },
        create: { entityId, key: name, value: JSON.stringify(next) },
        update: { value: JSON.stringify(next) },
      });
      moved += 1;
    }
  }
  return moved;
}

/** Move every row naming `from` to `to` in one transaction; counts by column. Open boards get the changed cards and projects. */
export async function moveRenamedBotRows(
  db: Pick<PrismaClient, "$transaction">, from: string, to: string,
): Promise<RenamedBotCounts> {
  const { counts, cards, projects } = await db.$transaction(async (tx) => {
    const projects = (await tx.agentProject.findMany({ where: { agentBotId: from }, select: { id: true } })).map(({ id }) => id);
    const cards = await renameCardBot(tx, from, to);
    const counts: RenamedBotCounts = { "AgentTask.agentBotId": cards.count };
    for (const column of Object.keys(BOT_COLUMNS)) {
      if (column !== "AgentTask.agentBotId") counts[column] = await moveColumn(tx, column, from, to);
    }
    Object.assign(counts, await moveJson(tx, from, to));
    counts["UserPreference.value"] = await movePreferences(tx, from, to);
    return { counts, cards: cards.open, projects };
  }, { timeout: 60_000 });
  void publishProjectChanged(new Set(projects));
  void announceTaskChange(new Set(cards));
  return Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0));
}
