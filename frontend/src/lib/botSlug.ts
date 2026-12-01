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
