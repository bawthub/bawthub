export type BotRouteState = "loading" | "valid" | "alias" | "unknown" | "unavailable";

/** The fields route resolution reads. `aliases` are the bot's retired slugs
 *  from llm-bawt (TASK-1900); null means they couldn't be read. */
export interface RoutableBot {
  slug: string;
  aliases?: readonly string[] | null;
  capabilities?: readonly string[] | null;
}

/** llm-bawt stores retired slugs in this cleaned form (its storage identity). */
export function aliasKey(slug: string): string {
  return slug.toLowerCase().replace(/[^a-z0-9_]/g, "") || "default";
}

/** The live bot a retired slug now points at, or null. A connected install's bot (`bot@install`) is never one of ours. */
export function botAliasTarget(slug: string, bots: readonly RoutableBot[]): string | null {
  if (slug.includes("@")) return null;
  const key = aliasKey(slug);
  return bots.find((b) => b.aliases?.includes(key))?.slug ?? null;
}

/** The ID to use for a saved or requested one: a renamed bot's old ID becomes its new one. */
export function currentBotId(slug: string, bots: readonly RoutableBot[]): string {
  return bots.some((b) => b.slug === slug) ? slug : botAliasTarget(slug, bots) ?? slug;
}

/**
 * Fail closed (TASK-1902): an unknown slug — a typo, a deleted bot — must
 * never land on a different bot. A retired slug llm-bawt recorded as an alias
 * resolves to its bot (TASK-1900); the caller redirects before any page,
 * selection or preference write runs. If any bot's aliases are unreadable, an
 * unmatched slug is "unavailable", not "unknown": it might be an alias.
 */
export function botRouteState(slug: string, bots: readonly RoutableBot[], isLoading: boolean, failed: boolean): BotRouteState {
  if (bots.some((b) => b.slug === slug)) return "valid";
  if (isLoading) return "loading";
  if (failed || bots.length === 0) return "unavailable";
  if (botAliasTarget(slug, bots)) return "alias";
  if (bots.some((b) => b.aliases === null)) return "unavailable";
  return "unknown";
}

/** The same URL with the bot segment replaced: path tail, query and hash kept. */
export function aliasRedirectPath(pathname: string, search: string, hash: string, target: string): string {
  const parts = pathname.split("/");
  // "/<surface>/<bot>/..." → parts = ["", surface, bot, ...]
  if (parts.length >= 3) parts[2] = encodeURIComponent(target);
  return `${parts.join("/")}${search}${hash}`;
}
