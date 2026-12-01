import { useBots } from "@/lib/useBots";
import { botAliasTarget, botRouteState, type BotRouteState } from "./botRouteState";

/**
 * Route validity for a bot slug against the FULL catalog, inactive bots
 * included: an inactive bot is real (history deep links must open), only an
 * unknown slug fails closed (TASK-1902). A retired slug resolves to its bot
 * (TASK-1900); read the target with `useBotAliasTarget`.
 */
export function useBotRouteState(slug: string): BotRouteState {
  const { bots, isLoading, error } = useBots({ includeInactive: true });
  return botRouteState(slug, bots, isLoading, Boolean(error));
}

export function useBotAliasTarget(slug: string): string | null {
  const { bots } = useBots({ includeInactive: true });
  return slug ? botAliasTarget(slug, bots) : null;
}
