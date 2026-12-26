import { BEHAVIOR_TAG, withTag } from "@/lib/botTags";
import type { BotRecord } from "@/lib/useBots";
import type { BotTag, BotTagUse } from "@/lib/api-types";

/**
 * Tag assignment from /tools/bot-tags (TASK-1398). The bot editor and this
 * page share one write path: patchBotProfile({ tags }) with the bot's full
 * tag set. Only a profile-less bot's assignment uses the DELETE endpoint.
 */

/** Consequence of the `inactive` tag. The bot editor banner shows the same copy. */
export const INACTIVE_CONSEQUENCE =
  "Hidden from bot lists and pickers, discovery and routing; excluded from task dispatch, idle jobs and initiative. New bot messages to it are refused. Its data is intact.";

const BEHAVIOR_SLUGS: ReadonlySet<string> = new Set(Object.values(BEHAVIOR_TAG));

/**
 * A profile-less bot keeps `private`/`no_global_search` while its data is
 * retained (TASK-2044): they keep that history out of cross-bot search, and
 * `private` stops orphan cleanup from dropping it. Purging the bot removes them.
 */
export function protectsRetainedData(tagSlug: string): boolean {
  return tagSlug === BEHAVIOR_TAG.private || tagSlug === BEHAVIOR_TAG.noGlobalSearch;
}

export const RETAINED_PRIVACY_NOTE =
  "Protects this deleted bot's retained history. Removing it can expose that history to search and orphan cleanup.";

/** The bot's settings in the bot editor (tools/bots reads `?bot=`). */
export function botSettingsHref(slug: string): string {
  return `/bots?bot=${encodeURIComponent(slug)}`;
}

/** Bots the "Add bot" picker offers for a tag: every bot not already carrying it. */
export function assignableBots(bots: readonly BotRecord[], uses: readonly BotTagUse[]): BotRecord[] {
  const assigned = new Set(uses.map((use) => use.bot));
  return bots.filter((bot) => !assigned.has(bot.slug));
}

/** Behaviour tags change visibility or privacy, so they are confirmed before writing. */
export function needsConfirm(tag: Pick<BotTag, "slug" | "kind">): boolean {
  return tag.kind === "behavior" || BEHAVIOR_SLUGS.has(tag.slug);
}

/** What the inline confirm says before a behaviour tag change. */
export function confirmCopy(tag: Pick<BotTag, "slug" | "name" | "description">, botName: string, adding: boolean): string {
  if (adding && tag.slug === BEHAVIOR_TAG.inactive) return `Make ${botName} inactive? ${INACTIVE_CONSEQUENCE}`;
  if (adding) return `Add ${tag.name} to ${botName}? ${tag.description}`.trim();
  if (tag.slug === BEHAVIOR_TAG.inactive) return `Reactivate ${botName}? It returns to bot lists, pickers, routing and task dispatch.`;
  return `Remove ${tag.name} from ${botName}? This changes who can see and find it. ${tag.description}`.trim();
}

export interface TagAssignmentApi {
  getBotProfile: (slug: string) => Promise<{ tags?: string[] | null }>;
  patchBotProfile: (
    slug: string,
    payload: { tags: string[]; expected_tags: string[]; updated_by?: string },
  ) => Promise<{ tags?: string[] | null }>;
}

/**
 * The bot's tags changed after the caller read them (TASK-1398): the PATCH
 * carried `expected_tags`, the server saved nothing (409 `tags_changed`), and
 * `currentTags` is the live set. Duck-typed on the ApiError shape.
 */
export function tagSetChanged(err: unknown): { message: string; currentTags: string[] } | null {
  const e = err as { status?: unknown; detail?: unknown; message?: unknown } | null;
  if (!e || typeof e !== "object" || e.status !== 409) return null;
  const detail = e.detail as { code?: unknown; message?: unknown; current_tags?: unknown } | null;
  if (!detail || detail.code !== "tags_changed" || !Array.isArray(detail.current_tags)) return null;
  const currentTags = detail.current_tags.filter((tag): tag is string => typeof tag === "string");
  const message = typeof detail.message === "string" ? detail.message : String(e.message ?? "");
  return { message, currentTags };
}

/** Bounded: a bot whose tags change this often needs a human, not a loop. */
export const TAG_WRITE_ATTEMPTS = 3;

/**
 * Add or remove one tag on one bot. The full set goes through the bot
 * editor's mutation as a compare-and-set against the set just read, so a
 * concurrent edit is never overwritten: on `tags_changed` the single-tag
 * intent is reapplied to the live set and retried, up to TAG_WRITE_ATTEMPTS.
 */
export async function setBotTagAssignment(
  api: TagAssignmentApi,
  input: { bot: string; tag: string; on: boolean; updatedBy?: string | null },
): Promise<string[]> {
  const profile = await api.getBotProfile(input.bot);
  if (!Array.isArray(profile.tags)) throw new Error(`${input.bot}'s tags couldn't be read; nothing was changed.`);
  let expected = profile.tags;
  for (let attempt = 1; ; attempt++) {
    const tags = withTag(expected, input.tag, input.on);
    try {
      const saved = await api.patchBotProfile(input.bot, {
        tags,
        expected_tags: expected,
        ...(input.updatedBy ? { updated_by: input.updatedBy } : {}),
      });
      return Array.isArray(saved.tags) ? saved.tags : tags;
    } catch (err) {
      const changed = tagSetChanged(err);
      if (!changed || attempt >= TAG_WRITE_ATTEMPTS) throw err;
      expected = changed.currentTags;
    }
  }
}
