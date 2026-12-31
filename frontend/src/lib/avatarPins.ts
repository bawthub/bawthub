/**
 * TASK-4741: which avatar a bot wears.
 *
 * A bot can have its own avatar pinned (`ACCOUNT_PREF_KEYS.avatarPins`, bot
 * slug → model path); every other bot wears the user's default. Picking
 * another is only "for now" (avatarForNow.ts) until it's pinned or made the default.
 *
 * Plain module: server code imports it too.
 */
export type AvatarPins = Readonly<Record<string, string>>;

/** The saved pins; anything unreadable is no pin. */
export function avatarPins(value: unknown): AvatarPins {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
}

/** The avatar pinned to `bot`, or null. */
export function pinnedAvatar(pins: AvatarPins, bot: string | null | undefined): string | null {
  return bot && Object.hasOwn(pins, bot) ? pins[bot] : null;
}

/** The bots wearing `path`: pinned to it, or on the default while that's the default. `first` leads when it's one of them. */
export function avatarWearers<B extends { slug: string }>(
  path: string, bots: readonly B[], pins: AvatarPins, defaultPath: string, first?: string | null,
): B[] {
  const worn = bots.filter((bot) => (pinnedAvatar(pins, bot.slug) ?? defaultPath) === path);
  return [...worn.filter((bot) => bot.slug === first), ...worn.filter((bot) => bot.slug !== first)];
}

/** "Ada, Bob and 4 more": the first `most` names, then how many are left. */
export function nameList(names: readonly string[], most = 3): string {
  const shown = names.length > most + 1 ? names.slice(0, most) : names;
  const left = names.length - shown.length;
  const parts = left ? [...shown, `${left} more`] : [...shown];
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0] ?? "";
}
