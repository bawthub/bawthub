import { NAVIGATION_CATALOG } from "./catalog";
import { resolveTasksLauncherTarget } from "./targets";
import { DEFAULT_NAV_FAVORITE_TARGETS } from "./favorites";
import { DEFAULT_MAIN_MENU } from "./main";
import { DEFAULT_TOOLS_MENU } from "./tools";
import { DEFAULT_LAUNCHER_STYLE, isLauncherStyleKey, LAUNCHER_STYLES } from "./styles";
import type {
  HomeMenuConfig,
  HomeRowConfig,
  HomeTileConfig,
  NavigationPayload,
  ResolvedHomeTile,
} from "./types";

export const DEFAULT_HOME_MENU: HomeMenuConfig = {
  rows: [
    {
      id: "home-primary",
      label: "Main menu",
      columns: 4,
      tileSize: "standard",
      items: [
        tile("home-chat", "chat"),
        tile("home-avatar", "avatar"),
        tile("home-bots", "bots"),
        tile("home-tools", "ops"),
        tile("home-docker", "ops.services"),
        tile("home-tasks", "tasks"),
        tile("home-repos", "repos"),
        { ...tile("home-studio", "studio"), wide: true },
        tile("home-settings", "settings"),
      ],
    },
  ],
};

export const DEFAULT_NAVIGATION_PAYLOAD: NavigationPayload = {
  version: 0,
  mainVersion: 0,
  toolsVersion: 0,
  entityId: "_anonymous",
  canAdmin: false,
  catalog: [...NAVIGATION_CATALOG],
  launcherStyles: [...LAUNCHER_STYLES],
  customDestinations: [],
  favorites: [...DEFAULT_NAV_FAVORITE_TARGETS],
  shortcuts: [],
  home: DEFAULT_HOME_MENU,
  main: DEFAULT_MAIN_MENU,
  tools: DEFAULT_TOOLS_MENU,
};

function tile(id: string, destinationKey: string): HomeTileConfig {
  return { id, target: { kind: "DESTINATION", destinationKey } };
}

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
