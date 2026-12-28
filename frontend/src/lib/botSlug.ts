/**
 * Bot slug — branded string type.
 *
 * Why a brand?
 * --------------------------------------------------------------------------
 * The whole bot-routing design treats the URL as the single source of truth
 * for "which bot is selected." Every navigation goes through a single helper
 * (`useNavigateToBot`) that demands a `BotSlug`, not an arbitrary string.
 * Branding makes it a *type error* to call that helper with a value that
 * hasn't been validated against the bot catalog — so we cannot accidentally
 * push the user into `/chat/<typo>` from internal code.
 *
 * Where the brand comes from:
 *   - `asBotSlug(s, bots)` — runtime-validate against the catalog. Use at
 *     every external boundary (URL params, query strings, user input).
 *   - `unsafeBotSlug(s)`  — escape hatch. Use only when an upstream guard
 *     has already validated the value (e.g. inside `BotShellLayout` after the
 *     route guard has run). Marked "unsafe" so reviewers grep for it.
 */

declare const BotSlugBrand: unique symbol;

export type BotSlug = string & { readonly [BotSlugBrand]: true };

export interface BotSlugCarrier {
  slug: string;
}

/**
 * Validates `value` against the live bot catalog. Returns a branded `BotSlug`
 * if the slug names a known bot, else `null`.
 */
export function asBotSlug(
  value: string | null | undefined,
  bots: readonly BotSlugCarrier[],
): BotSlug | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return bots.some((b) => b.slug === trimmed) ? (trimmed as BotSlug) : null;
}

/**
 * Brand-cast without validation. Use only when an upstream guard has already
 * proven the slug is valid (e.g. inside `BotShellLayout` after redirect).
 */
export function unsafeBotSlug(value: string): BotSlug {
  return value as BotSlug;
}

/**
 * What a bot ID looks like, for checking one that arrives from outside. Longer
 * than a new ID may be: saved IDs over that limit can still be in use.
 */
export const BOT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** The longest ID a new bot may have; the server's `MAX_BOT_SLUG` (its database table names must fit). */
export const NEW_BOT_SLUG_MAX = 42;

/** A new bot's ID is shorter and needs a second character, the same rule the server applies. */
export function isNewBotSlug(value: string): boolean {
  return value.length >= 2 && value.length <= NEW_BOT_SLUG_MAX && BOT_SLUG_RE.test(value);
}

export const NEW_BOT_SLUG_RULE = `Use 2–${NEW_BOT_SLUG_MAX} characters. Start with a lowercase letter or number. Hyphens and underscores are allowed after that.`;

/** The bot ID a name suggests; empty when the name has no usable letters or numbers. */
export function botSlugFromName(name: string): string {
  return name.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, NEW_BOT_SLUG_MAX).replace(/-+$/, "");
}

/** The ID a bot gets when it is given `name`, or null when it keeps `slug`; the server's `slug_after`. */
export function idForName(slug: string, name: string): string | null {
  const id = botSlugFromName(name);
  // IDs that differ only in punctuation are one ID in storage.
  const stored = (value: string) => value.replace(/[^a-z0-9_]/g, "");
  return isNewBotSlug(id) && stored(id) !== stored(slug) ? id : null;
}

/** The ID a new bot gets from its name: valid for any name, and numbered (`dash-2`) when `used` already has it. */
export function freeBotSlug(name: string, used: ReadonlySet<string>): string {
  if (!name.trim()) return "";
  const suggested = botSlugFromName(name);
  const slug = isNewBotSlug(suggested) ? suggested : suggested ? `${suggested}-bot` : "bot";
  let free = slug;
  for (let n = 2; used.has(free); n += 1) {
    free = `${slug.slice(0, NEW_BOT_SLUG_MAX - `-${n}`.length).replace(/[-_]+$/, "")}-${n}`;
  }
  return free;
}
