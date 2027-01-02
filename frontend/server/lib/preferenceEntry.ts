/**
 * TASK-3288: per-entry writes for object-valued preferences (per-bot maps).
 *
 * A whole-map PUT from a window holding a stale copy silently dropped entries
 * that window never saw (a bot test in a long-lived browser turned the user's
 * Speak responses off for another bot). These change exactly one entry in a
 * single SQL statement, so concurrent writers from any device never lose each
 * other's entries.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { listBots } from "./botInfo";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { STREAMING_VOICE_PREF_KEY } from "@/lib/streamingVoicePrefKey";

type JsonMap = Record<string, unknown>;

function asMap(raw: string | null | undefined): JsonMap {
  try {
    const parsed = raw == null ? {} : JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as JsonMap : {};
  } catch {
    return {};
  }
}

// The stored text as a jsonb object; anything else (absent, scalar, array) is {}.
const STORED_OBJECT = Prisma.sql`(CASE WHEN jsonb_typeof("UserPreference"."value"::jsonb) = 'object'
  THEN "UserPreference"."value"::jsonb ELSE '{}'::jsonb END)`;

/** Set `entry` to `value` (null removes it) and return the saved map. */
export async function patchPreferenceEntry(
  entityId: string, key: string, entry: string, value: unknown, db: Pick<typeof prisma, "$queryRaw"> = prisma,
): Promise<JsonMap> {
  const remove = value === null;
  const inserted = JSON.stringify(remove ? {} : { [entry]: value });
  const merged = remove
    ? Prisma.sql`(${STORED_OBJECT} - ${entry}::text)::text`
    : Prisma.sql`(${STORED_OBJECT} || jsonb_build_object(${entry}::text, ${JSON.stringify(value)}::jsonb))::text`;
  const rows = await db.$queryRaw<{ value: string }[]>`
    INSERT INTO "UserPreference" ("entityId", "key", "value", "updatedAt")
    VALUES (${entityId}, ${key}, ${inserted}, now())
    ON CONFLICT ("entityId", "key") DO UPDATE SET "value" = ${merged}, "updatedAt" = now()
    RETURNING "value"`;
  return asMap(rows[0]?.value);
}


/** Remove `stale` entries in one statement; returns the saved map. */
export async function removePreferenceEntries(entityId: string, key: string, stale: string[]): Promise<JsonMap | null> {
  if (!stale.length) return null;
  const rows = await prisma.$queryRaw<{ value: string }[]>`
    UPDATE "UserPreference" SET "value" = (${STORED_OBJECT} - ${stale}::text[])::text, "updatedAt" = now()
    WHERE "entityId" = ${entityId} AND "key" = ${key}
    RETURNING "value"`;
  return rows[0] ? asMap(rows[0].value) : null;
}

/** Entries naming bots absent from a successfully read, non-empty roster. */
export function staleBotEntries(map: JsonMap, roster: ReadonlySet<string>, keep: string): string[] {
  if (roster.size === 0) return [];
  return Object.keys(map).filter((slug) => slug !== keep && !roster.has(slug));
}

/** Per-bot maps drop entries for deleted bots on their next write. An unreadable roster prunes nothing. */
async function pruneDeletedBots(entityId: string, key: string, entry: string, saved: JsonMap): Promise<JsonMap> {
  let roster: Set<string>;
  try {
    roster = new Set((await listBots({ throwOnError: true })).map((bot) => bot.slug));
  } catch {
    return saved;
  }
  return (await removePreferenceEntries(entityId, key, staleBotEntries(saved, roster, entry))) ?? saved;
}

export const PREFERENCE_ENTRY_PRUNERS: Record<string, (entityId: string, key: string, entry: string, saved: JsonMap) => Promise<JsonMap>> = {
  [STREAMING_VOICE_PREF_KEY]: pruneDeletedBots,
  [ACCOUNT_PREF_KEYS.avatarPins]: pruneDeletedBots,
};
