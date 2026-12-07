import { NAVIGATION_CATALOG } from "./catalog";
import { navigationTargetIdentity, parseNavigationTarget, resolveNavigationTarget } from "./targets";
import { isRecord, NAVIGATION_ID_PATTERN } from "./types";
import type { NavigationFavorite, NavigationPayload, ResolvedNavigationFavorite } from "./types";

export const NAV_FAVORITES_SETTING_KEY = "nav_favorites";
export const MAX_NAV_FAVORITES = 10;

export const DEFAULT_NAV_FAVORITE_TARGETS: NavigationFavorite[] = [
  { id: "default-models", target: { kind: "DESTINATION", destinationKey: "settings.models" } },
  { id: "default-campus", target: { kind: "DESTINATION", destinationKey: "bots.campus" } },
  { id: "default-board", target: { kind: "DESTINATION", destinationKey: "tasks.board", search: "?updated=all" } },
];

export function parseNavigationFavoriteTargets(rawValue: unknown): NavigationFavorite[] {
  let source: unknown = rawValue;
  if (typeof source === "string") {
    try { source = JSON.parse(source); } catch { return []; }
  }
  if (!Array.isArray(source)) return [];
  const favorites: NavigationFavorite[] = [];
  const ids = new Set<string>();
  const targets = new Set<string>();
  for (const entry of source) {
    if (!isRecord(entry) || typeof entry.id !== "string" || !NAVIGATION_ID_PATTERN.test(entry.id)) continue;
    const target = parseNavigationTarget(entry.target, { allowPath: true, catalog: NAVIGATION_CATALOG });
    if (!target || ids.has(entry.id)) continue;
    const identity = navigationTargetIdentity(target);
    if (targets.has(identity)) continue;
    if (entry.label !== undefined && (typeof entry.label !== "string" || !entry.label.trim() || entry.label.trim().length > 80)) continue;
    ids.add(entry.id);
    targets.add(identity);
    favorites.push({ id: entry.id, target, ...(typeof entry.label === "string" ? { label: entry.label.trim() } : {}) });
    if (favorites.length >= MAX_NAV_FAVORITES) break;
  }
  return favorites;
}

export function resolveNavigationFavorites(
  favorites: ReadonlyArray<NavigationFavorite>,
  payload: Pick<NavigationPayload, "catalog" | "customDestinations">,
): ResolvedNavigationFavorite[] {
  return favorites.flatMap((favorite) => {
    const resolved = resolveNavigationTarget(favorite.target, payload);
    return resolved ? [{ ...favorite, ...resolved, label: favorite.label?.trim() || resolved.label }] : [];
  });
}
