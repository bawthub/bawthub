export const DEFAULT_MATCH_MODE = "trgm";
export const DEFAULT_SORT_BY = "relevance";
export const DEFAULT_TIME_RANGE = "all";

export const SPOTLIGHT_PREF_KEYS = {
  defaultsVersion: "spotlight-defaults-version",
  providers: "spotlight-providers",
  matchMode: "spotlight-match-mode",
  sortBy: "spotlight-sort",
  timeRange: "spotlight-time-range",
} as const;

/**
 * Bump whenever a new baseline must repair saved facets that make ordinary
 * global search look broken. The migration intentionally leaves the provider
 * selection alone: narrowing Types is explicit and visibly disclosed, while
 * match/sort/time defaults have changed underneath existing users before.
 */
export const SPOTLIGHT_DEFAULTS_VERSION = 3;

export function spotlightDefaultsMigration(
  storedVersion: unknown,
): Record<string, unknown> | null {
  if (storedVersion === SPOTLIGHT_DEFAULTS_VERSION) return null;
  return {
    [SPOTLIGHT_PREF_KEYS.matchMode]: DEFAULT_MATCH_MODE,
    [SPOTLIGHT_PREF_KEYS.sortBy]: DEFAULT_SORT_BY,
    [SPOTLIGHT_PREF_KEYS.timeRange]: DEFAULT_TIME_RANGE,
    [SPOTLIGHT_PREF_KEYS.defaultsVersion]: SPOTLIGHT_DEFAULTS_VERSION,
  };
}
