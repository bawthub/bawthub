import { NAVIGATION_CATALOG } from "./catalog";
import { resolveTasksLauncherTarget } from "./targets";
import { DEFAULT_MAIN_MENU } from "./main";
import { DEFAULT_LAUNCHER_STYLE, isLauncherStyleKey, LAUNCHER_STYLES } from "./styles";
import type {
  HomeMenuConfig,
  HomeRowConfig,
  HomeTileConfig,
  NavigationPayload,
  ResolvedHomeTile,
} from "./types";
import { PRODUCT_DEFAULTS } from "../productDefaults";

export const DEFAULT_HOME_MENU: HomeMenuConfig = PRODUCT_DEFAULTS.menus.home;

export const DEFAULT_NAVIGATION_PAYLOAD: NavigationPayload = {
  version: 0,
  mainVersion: 0,
  entityId: "_anonymous",
  canAdmin: false,
  catalog: [...NAVIGATION_CATALOG],
  launcherStyles: [...LAUNCHER_STYLES],
  customDestinations: [],
  favorites: [],
  shortcuts: [],
  home: DEFAULT_HOME_MENU,
  main: DEFAULT_MAIN_MENU,
};

export function resolveHomeTile(
  tileConfig: HomeTileConfig,
  payload: Pick<NavigationPayload, "catalog" | "customDestinations">,
): ResolvedHomeTile | null {
  if (tileConfig.target.kind === "PATH") return null;
  const resolved = resolveTasksLauncherTarget(tileConfig.id, tileConfig.target, payload);
  if (!resolved) return null;
  return {
    id: tileConfig.id,
    destinationKey: resolved.destinationKey,
    label: tileConfig.label?.trim() || resolved.label,
    description: tileConfig.description?.trim() || resolved.description,
    emoji: tileConfig.emoji?.trim() || resolved.emoji,
    launcherStyle: validStyle(tileConfig.launcherStyle, resolved.launcherStyle),
    href: resolved.href,
    external: resolved.external,
    wide: Boolean(tileConfig.wide),
    hidden: Boolean(tileConfig.hidden),
    animationKey: resolved.destinationKey ? animationKeyFor(resolved.destinationKey) : "default",
  };
}

export function resolveHomeRows(payload: NavigationPayload): Array<HomeRowConfig & { resolvedItems: ResolvedHomeTile[] }> {
  return payload.home.rows.map((row) => ({
    ...row,
    resolvedItems: row.items
      .map((item) => resolveHomeTile(item, payload))
      .filter((item): item is ResolvedHomeTile => item !== null && !item.hidden),
  }));
}

function validStyle(override: string | undefined, fallback: string): string {
  if (isLauncherStyleKey(override)) return override;
  return isLauncherStyleKey(fallback) ? fallback : DEFAULT_LAUNCHER_STYLE;
}

function animationKeyFor(destinationKey: string): string {
  const base = destinationKey.split(".")[0] ?? "default";
  // Bots, Ops and Settings keep the animation the Tools tile had.
  if (["bots", "ops", "settings"].includes(base)) return "tools";
  return ["voice", "chat", "avatar", "tasks", "repos", "studio"].includes(base)
    ? base
    : "default";
}

/** How a launcher row is laid out: a row with fewer tiles than its configured
 * columns stretches them across the width (wide tiles count two), and the CSS
 * balances a row of plain tiles by their number. */
export function launcherLayout(columns: number, tiles: ReadonlyArray<{ wide: boolean }>) {
  const wide = tiles.filter((tile) => tile.wide).length;
  return { "data-columns": Math.max(1, Math.min(columns, tiles.length + wide)), "data-tiles": wide ? "wide" : tiles.length };
}
