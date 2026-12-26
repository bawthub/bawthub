/** The one reader of a bot's address: `/chat/<bot>[/…]` and `/avatar/<bot>[/…]`. */
export interface BotRoute {
  surface: "chat" | "avatar";
  bot: string;
}

/** Pages that live under a surface but aren't a bot ("bones" is an old link that opens the avatar). */
const SURFACE_PAGES: Record<BotRoute["surface"], ReadonlySet<string>> = {
  chat: new Set(["history"]),
  avatar: new Set(["animations", "bones"]),
};

/** The bot a path shows, or null when it shows none. */
export function botRoute(pathname: string): BotRoute | null {
  const match = /^\/(chat|avatar)\/([^/?#]+)/.exec(pathname);
  if (!match) return null;
  const surface = match[1] as BotRoute["surface"];
  if (SURFACE_PAGES[surface].has(match[2])) return null;
  try {
    return { surface, bot: decodeURIComponent(match[2]) };
  } catch {
    return { surface, bot: match[2] };
  }
}

/** The bot whose chat a path shows, or null. */
export function chatRouteBot(pathname: string): string | null {
  const route = botRoute(pathname);
  return route?.surface === "chat" ? route.bot : null;
}
