/**
 * TASK-1329: bot tags are the one source of bot behaviour. Code checks tags,
 * never bot slugs. Pure helpers shared by the SPA and the Hono server.
 *
 * Behaviour tags are system vocabulary owned by llm-bawt
 * (`llm_bawt/bot_tags/vocabulary.py`); role tags are catalog data.
 *
 * Enforcement fails restrictive, mirroring llm-bawt's resolver (BOT_TAGS.md §5.2):
 * a missing bot or unreadable tags (`tags: null`) counts as private and inactive.
 * Effective private also honours the legacy `include_in_global_search = false`
 * mirror (§4.1), and private implies no_global_search (§3).
 */

export const BEHAVIOR_TAG = {
  private: "private",
  noGlobalSearch: "no_global_search",
  inactive: "inactive",
  /** Grant tag (TASK-1609): may decide other bots' ops approvals. See `@/lib/botGrants`. */
  approveOps: "approve_ops",
} as const;

export type BehaviorTag = (typeof BEHAVIOR_TAG)[keyof typeof BEHAVIOR_TAG];

export interface TaggedBot {
  /** Sorted tag slugs. `null`/absent means the tags could not be read, never "no tags". */
  tags?: readonly string[] | null;
  include_in_global_search?: boolean | null;
}

type MaybeBot = TaggedBot | null | undefined;

/** The bot's tags when they are known; `null` when the bot or its tags are unreadable. */
export function knownTags(bot: MaybeBot): readonly string[] | null {
  return bot && Array.isArray(bot.tags) ? bot.tags : null;
}

/** True only when the tag is known to be assigned. Display hints only; never enforcement. */
export function hasBotTag(bot: MaybeBot, tag: string): boolean {
  return knownTags(bot)?.includes(tag) ?? false;
}

/** Holds the approve_ops grant (TASK-1609). Display only; llm-bawt re-checks on every decision. */
export function isOpsApprover(bot: MaybeBot): boolean {
  return hasBotTag(bot, BEHAVIOR_TAG.approveOps);
}

/** Effective private: tagged private, legacy flag false, or unknown (restrictive). */
export function isPrivateBot(bot: MaybeBot): boolean {
  const tags = knownTags(bot);
  if (!tags) return true;
  return tags.includes(BEHAVIOR_TAG.private) || bot?.include_in_global_search === false;
}

/** Effective inactive for enforcement: tagged inactive, or unknown (restrictive). */
export function isInactiveBot(bot: MaybeBot): boolean {
  const tags = knownTags(bot);
  return !tags || tags.includes(BEHAVIOR_TAG.inactive);
}

/** Member of aggregate/global search: ¬private ∧ ¬no_global_search. */
export function isSearchableBot(bot: MaybeBot): boolean {
  return !isPrivateBot(bot) && !hasBotTag(bot, BEHAVIOR_TAG.noGlobalSearch);
}

/** May be given work (dispatch, next actions, initiatives): ¬private ∧ ¬inactive. */
export function isWorkEligibleBot(bot: MaybeBot): boolean {
  return !isPrivateBot(bot) && !isInactiveBot(bot);
}

/**
 * List visibility in the user's UI: hides bots known to be inactive. Unreadable tags
 * keep the bot listed (operator display, not enforcement); servers still refuse.
 */
export function isListedBot(bot: MaybeBot): boolean {
  return !hasBotTag(bot, BEHAVIOR_TAG.inactive);
}

/** The tag set with `slug` switched on or off, sorted to match the API's order. */
export function withTag(tags: readonly string[], slug: string, on: boolean): string[] {
  const next = new Set(tags);
  if (on) next.add(slug);
  else next.delete(slug);
  return [...next].sort();
}

/**
 * The `tags` to send in a profile PATCH (a full-set replace): the edited set only
 * when both it and the saved set are readable and they differ. Otherwise
 * undefined, so the save leaves assignments untouched.
 */
export function changedTags(next: readonly string[] | null, saved: readonly string[] | null): string[] | undefined {
  if (!next || !saved) return undefined;
  const a = [...next].sort();
  const b = [...saved].sort();
  return a.length === b.length && a.every((tag, i) => tag === b[i]) ? undefined : a;
}
