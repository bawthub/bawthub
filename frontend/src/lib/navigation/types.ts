import type { AppActionId } from "@/lib/appActions";

export type NavigationParamSource = "bots";

export const NAVIGATION_TONES = [
  "slate",
  "cyan",
  "blue",
  "violet",
  "amber",
  "emerald",
  "pink",
  "orange",
  "rose",
  "teal",
  "indigo",
] as const;

export type NavigationTone = (typeof NAVIGATION_TONES)[number];

export interface NavigationAliasDefinition {
  from: string;
  to?: string;
}

export interface NavigationChromeDefinition {
  botControls: boolean;
  bookmark: boolean;
  autoHideBotBar: boolean;
  pageOwnedSubNav: boolean;
}

export interface NavigationSectionDefinition {
  id: string;
  label: string;
  description: string;
  search: string;
  keywords: readonly string[];
  icon: string;
}

export interface NavigationDestinationDefinition {
  key: string;
  path: string;
  label: string;
  title: string;
  description: string;
  keywords: string[];
  icon: string;
  emoji: string;
  tone: NavigationTone;
  launcherStyle: string;
  chrome: NavigationChromeDefinition;
  aliases?: NavigationAliasDefinition[];
  /** Addressable page sections, shared by the page tabs and global search. */
  sections?: readonly NavigationSectionDefinition[];
  params?: Record<string, { source: NavigationParamSource; label: string }>;
  locked?: boolean;
}

export interface LauncherStyleDefinition {
  key: string;
  label: string;
  gradient: string;
  hoverGlow: string;
}

export interface NavCustomDestination {
  id: string;
  kind: "INTERNAL" | "EXTERNAL";
  label: string;
  description: string;
  path: string | null;
  url: string | null;
  icon: string;
  emoji: string;
  tone: string;
  launcherStyle: string;
}

export type NavigationTarget =
  | { kind: "DESTINATION"; destinationKey: string; params?: Record<string, string>; search?: string; hash?: string }
  | { kind: "CUSTOM"; customId: string }
  | { kind: "PATH"; path: string };

/** A shortcut that runs a first-party app action (TASK-1694) instead of navigating. */
export interface AppActionTarget {
  kind: "ACTION";
  actionId: AppActionId;
}

/** What a keyboard shortcut can do. Menus, tiles and favorites stay navigation-only. */
export type ShortcutTarget = NavigationTarget | AppActionTarget;

export interface HomeTileConfig {
  id: string;
  target: NavigationTarget;
  label?: string;
  description?: string;
  emoji?: string;
  launcherStyle?: string;
  wide?: boolean;
  hidden?: boolean;
}

export interface HomeRowConfig {
  id: string;
  label: string;
  columns: 1 | 2 | 3 | 4;
  tileSize: "standard" | "compact";
  items: HomeTileConfig[];
}

export interface HomeMenuConfig {
  rows: HomeRowConfig[];
}

export interface MainMenuItemConfig {
  id: string;
  target: NavigationTarget;
  label?: string;
  description?: string;
  icon?: string;
  tone?: NavigationTone;
  activePath?: string;
  matchExact?: boolean;
  hidden?: boolean;
  /**
   * Id of one of this section's pages: where press-and-hold and a click on the
   * pill go (TASK-2319). Unset, removed or hidden falls back to the section's own page.
   */
  shortcutId?: string;
  children?: MainMenuEntryConfig[];
}

/**
 * A named, non-navigating group of sibling entries (TASK-1356). It renders as
 * a trigger that opens its members; it has no target and no href. Groups do
 * not nest, and they do not count toward the link depth limit.
 */
export interface MainMenuGroupConfig {
  id: string;
  kind: "GROUP";
  label: string;
  description?: string;
  icon?: string;
  tone?: NavigationTone;
  hidden?: boolean;
  children: MainMenuItemConfig[];
}

/** One entry in a main-menu list: a link (no `kind`) or a group. */
export type MainMenuEntryConfig = MainMenuItemConfig | MainMenuGroupConfig;

export function isMainMenuGroup(entry: MainMenuEntryConfig): entry is MainMenuGroupConfig {
  return (entry as { kind?: unknown }).kind === "GROUP";
}

export interface MainMenuConfig {
  items: MainMenuEntryConfig[];
}

export const TOOLS_LAUNCHER_TONES = [
  "amber",
  "sky",
  "violet",
  "pink",
  "orange",
  "emerald",
  "indigo",
  "blue",
  "rose",
  "slate",
  "teal",
  "lime",
] as const;

export type ToolsLauncherTone = (typeof TOOLS_LAUNCHER_TONES)[number];

export function isNavigationTone(value: unknown): value is NavigationTone {
  return typeof value === "string" && (NAVIGATION_TONES as readonly string[]).includes(value);
}

export function isToolsLauncherTone(value: unknown): value is ToolsLauncherTone {
  return typeof value === "string" && (TOOLS_LAUNCHER_TONES as readonly string[]).includes(value);
}

/** Shared id rule for menu items, custom destinations and favorites. */
export const NAVIGATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export interface ToolsMenuItemConfig {
  id: string;
  target: NavigationTarget;
  label?: string;
  description?: string;
  emoji?: string;
  tone?: ToolsLauncherTone;
  hidden?: boolean;
}

export interface ToolsMenuConfig {
  items: ToolsMenuItemConfig[];
}

export interface NavigationFavorite {
  id: string;
  target: NavigationTarget;
  label?: string;
}

export interface ResolvedNavigationFavorite extends NavigationFavorite {
  destinationKey: string | null;
  href: string;
  label: string;
  icon: string;
  tone: NavigationTone;
}

export interface NavigationShortcut {
  id: string;
  chord: string;
  target: ShortcutTarget;
  enabled: boolean;
  source: "USER" | "GLOBAL";
}

export interface NavigationPayload {
  version: number;
  mainVersion: number;
  toolsVersion: number;
  entityId: string;
  canAdmin: boolean;
  catalog: NavigationDestinationDefinition[];
  launcherStyles: LauncherStyleDefinition[];
  customDestinations: NavCustomDestination[];
  favorites: NavigationFavorite[];
  shortcuts: NavigationShortcut[];
  home: HomeMenuConfig;
  main: MainMenuConfig;
  tools: ToolsMenuConfig;
}

export interface ResolvedHomeTile {
  id: string;
  destinationKey: string | null;
  label: string;
  description: string;
  emoji: string;
  launcherStyle: string;
  href: string;
  external: boolean;
  wide: boolean;
  hidden: boolean;
  animationKey: string;
}

export interface ResolvedMainMenuItem {
  kind: "LINK";
  id: string;
  destinationKey: string | null;
  label: string;
  description: string;
  icon: string;
  tone: NavigationTone;
  href: string;
  external: boolean;
  activePath: string;
  matchExact: boolean;
  hidden: boolean;
  /** Where hold and a pill click go: the chosen page's href, else `href`. */
  shortcutHref: string;
  children: ResolvedMainMenuEntry[];
}

/** A resolved group: visible members only; never rendered when empty. */
export interface ResolvedMainMenuGroup {
  kind: "GROUP";
  id: string;
  label: string;
  description: string;
  icon: string;
  tone: NavigationTone;
  children: ResolvedMainMenuItem[];
}

export type ResolvedMainMenuEntry = ResolvedMainMenuItem | ResolvedMainMenuGroup;

export interface ResolvedToolsMenuItem {
  id: string;
  destinationKey: string | null;
  label: string;
  description: string;
  emoji: string;
  tone: ToolsLauncherTone;
  href: string;
  external: boolean;
  hidden: boolean;
}

/** Single source for menu keys: each key is also the payload/snapshot field holding that menu. */
export interface NavigationMenuConfigs {
  home: HomeMenuConfig;
  main: MainMenuConfig;
  tools: ToolsMenuConfig;
}

export type NavigationMenuKey = keyof NavigationMenuConfigs;

export const NAVIGATION_MENU_KEYS = ["home", "main", "tools"] as const satisfies readonly NavigationMenuKey[];

export type NavigationMenuConfig = NavigationMenuConfigs[NavigationMenuKey];

export type NavigationMenuSaveRequest<K extends NavigationMenuKey = NavigationMenuKey> = {
  expectedVersion: number;
  customDestinations: NavCustomDestination[];
} & { [P in K]: NavigationMenuConfigs[P] };

export interface FavoritesNavigationSaveRequest {
  favorites: NavigationFavorite[];
}

export interface ShortcutsNavigationSaveRequest {
  shortcuts: NavigationShortcut[];
}

export interface NavigationRevision {
  id: string;
  menuKey: NavigationMenuKey;
  version: number;
  authorId: string;
  createdAt: string;
}

export interface NavigationRevisionMutationRequest {
  menuKey: NavigationMenuKey;
  expectedVersion: number;
}
