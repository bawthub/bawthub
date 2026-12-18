/**
 * Regenerate src/lib/productDefaults.generated.ts from a reference install's
 * saved settings (TASK-2936). Run with tsx:
 *
 *   tsx scripts/sync-product-defaults.ts <snapshot.json> [--check]
 *
 * The snapshot is the JSON printed by scripts/product-defaults-snapshot.sql.
 * Only the keys listed in src/lib/productDefaults.ts are read. Personal items
 * (custom links, bot-specific targets, paths) are left out; anything the
 * reference install never saved keeps its current default.
 *
 * Exit 0: defaults unchanged. Exit 3: the file was rewritten (or, with
 * --check, would be). Exit 1: bad input.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deserializeHome, deserializeMain, deserializeTools, type MenuItemRow } from "../server/lib/navigation/menuRows";
import { savedMenu } from "../server/lib/navigation/savedMenu";
import { parseNavigationFavoriteTargets } from "../src/lib/navigation/favorites";
import { GAP } from "../src/app/chat/action-tiles/order";
import { isToolChipFamily, sanitizeToolChipColors } from "../src/lib/toolChipColors";
import {
  PRODUCT_DEFAULTS,
  SYNCED_ACCOUNT_PREFERENCE_KEYS,
  SYNCED_GLOBAL_PREFERENCE_KEYS,
} from "../src/lib/productDefaults";
import { isLauncherStyleKey } from "../src/lib/navigation/styles";
import { isMainMenuGroup, isNavigationTone, isToolsLauncherTone } from "../src/lib/navigation/types";
import type {
  HomeMenuConfig,
  HomeTileConfig,
  MainMenuEntryConfig,
  MainMenuItemConfig,
  NavigationTarget,
  ToolsMenuConfig,
  ToolsMenuItemConfig,
} from "../src/lib/navigation/types";

const GENERATED = resolve(dirname(fileURLToPath(import.meta.url)), "../src/lib/productDefaults.generated.ts");

interface MenuSnapshot { seenKeys?: unknown; items?: MenuItemRow[] | null }
export interface ProductDefaultsSnapshot {
  account?: Record<string, string> | null;
  global?: Record<string, string> | null;
  favorites?: string | null;
  menus?: Partial<Record<"home" | "main" | "tools", MenuSnapshot>> | null;
}

type Defaults = typeof PRODUCT_DEFAULTS;

// Only approved, portable fields leave the reference install. Free-form
// values (labels, active paths, link queries, tile keys) go only when the
// shipped defaults already carry that exact value: a new one needs a reviewed
// hand edit first, otherwise the catalog's own label and path apply.
// Descriptions and hashes never go.
interface Approved { labels: Set<string>; paths: Set<string>; links: Set<string>; tiles: Set<string> }

function approvedValues(current: Defaults): Approved {
  const ok: Approved = { labels: new Set(), paths: new Set(), links: new Set(), tiles: new Set([GAP]) };
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== "object") return;
    const row = value as Record<string, unknown>;
    if (typeof row.label === "string") ok.labels.add(row.label);
    if (typeof row.activePath === "string") ok.paths.add(row.activePath);
    if (row.kind === "DESTINATION" && typeof row.search === "string") ok.links.add(`${row.destinationKey}${row.search}`);
    Object.values(row).forEach(walk);
  };
  walk(current.menus);
  walk(current.favorites);
  const tiles = current.accountPreferences["chat-action-tile-order-v2"];
  if (Array.isArray(tiles)) tiles.forEach((key) => typeof key === "string" && ok.tiles.add(key));
  return ok;
}

const ICON = /^(lucide|nav):[A-Za-z0-9]{1,60}$/;
const DENSITY = new Set(["minimal", "preview", "expanded"]);

/** A built-in destination with at most a simple query; null for custom links, paths, bot params or anything else. */
export function shareableTarget(target: NavigationTarget, ok: Approved): NavigationTarget | null {
  if (target.kind !== "DESTINATION" || target.params) return null;
  return {
    kind: "DESTINATION",
    destinationKey: target.destinationKey,
    ...(target.search && ok.links.has(`${target.destinationKey}${target.search}`) ? { search: target.search } : {}),
  };
}

const label = (value: unknown, ok: Approved) => (typeof value === "string" && ok.labels.has(value) ? { label: value } : {});
const flag = (name: "hidden" | "wide" | "matchExact", value: unknown) => (value === true ? { [name]: true } : {});

const isBool = (value: unknown) => typeof value === "boolean";
const isDensity = (value: unknown) => typeof value === "string" && DENSITY.has(value);
/** Value shapes each synced preference may take; anything else keeps the current default. */
const PREFERENCE_SHAPES: Record<string, (value: unknown, ok: Approved) => boolean> = {
  "chat-action-tile-order-v2": (v, ok) => Array.isArray(v) && v.length <= 64 && v.every((k) => typeof k === "string" && ok.tiles.has(k)),
  "chat-inject-user-prefix": isBool,
  "chat-navigation-mode": (v) => v === "page" || v === "messages" || v === "prompts" || v === "turns",
  "chat-show-author-model": isBool,
  "chat-show-timeline": isBool,
  "chat-tool-card-auto-density": (v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    const { default: fallback, families, tools, ...rest } = v as Record<string, unknown>;
    if (Object.keys(rest).length || (fallback !== undefined && !isDensity(fallback))) return false;
    const familiesOk = families === undefined || (!!families && typeof families === "object" && !Array.isArray(families)
      && Object.entries(families).every(([family, density]) => isToolChipFamily(family) && isDensity(density)));
    // TASK-3415: per-tool states keyed by short tool name.
    const toolsOk = tools === undefined || (!!tools && typeof tools === "object" && !Array.isArray(tools)
      && Object.entries(tools).every(([name, density]) => /^[A-Za-z0-9_.-]{1,128}$/.test(name) && isDensity(density)));
    return familiesOk && toolsOk;
  },
  "chat-tool-card-density": (v) => v === "auto" || isDensity(v),
  "chat-tool-wrap": isBool,
  "tool-header-outline": isBool,
  "tool-chip-colors": (v) => !!v && typeof v === "object" && !Array.isArray(v),
};

function parsed(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try { return JSON.parse(raw); } catch { return undefined; }
}

function pickPreferences(
  keys: readonly string[], saved: Record<string, string> | null | undefined, current: Record<string, unknown>, ok: Approved,
) {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const value = parsed(saved?.[key]);
    if (value !== undefined && PREFERENCE_SHAPES[key]?.(value, ok)) out[key] = value;
    else if (current[key] !== undefined) out[key] = current[key];
  }
  return out;
}

function shareableMain(entries: MainMenuEntryConfig[], ok: Approved): MainMenuEntryConfig[] {
  return entries.flatMap((entry): MainMenuEntryConfig[] => {
    const common = {
      id: entry.id,
      ...(typeof entry.icon === "string" && ICON.test(entry.icon) ? { icon: entry.icon } : {}),
      ...(isNavigationTone(entry.tone) ? { tone: entry.tone } : {}),
      ...flag("hidden", entry.hidden),
    };
    if (isMainMenuGroup(entry)) {
      const children = shareableMain(entry.children, ok) as MainMenuItemConfig[];
      return [{ ...common, kind: "GROUP", label: ok.labels.has(entry.label) ? entry.label : "Group", children }];
    }
    const target = shareableTarget(entry.target, ok);
    if (!target) return [];
    const children = entry.children ? shareableMain(entry.children, ok) : undefined;
    const childIds = new Set((children ?? []).flatMap((child) => isMainMenuGroup(child) ? [child.id, ...child.children.map((c) => c.id)] : [child.id]));
    return [{
      ...common,
      target,
      ...label(entry.label, ok),
      ...(typeof entry.activePath === "string" && ok.paths.has(entry.activePath) ? { activePath: entry.activePath } : {}),
      ...flag("matchExact", entry.matchExact),
      ...(entry.shortcutId && childIds.has(entry.shortcutId) ? { shortcutId: entry.shortcutId } : {}),
      ...(children?.length ? { children } : {}),
    }];
  });
}

function shareableHome(menu: HomeMenuConfig, ok: Approved): HomeMenuConfig {
  return {
    rows: menu.rows.map((row) => ({
      id: row.id,
      label: ok.labels.has(row.label) ? row.label : "Menu row",
      columns: row.columns,
      tileSize: row.tileSize,
      items: row.items.flatMap((tile): HomeTileConfig[] => {
        const target = shareableTarget(tile.target, ok);
        return target ? [{
          id: tile.id,
          target,
          ...(isLauncherStyleKey(tile.launcherStyle) ? { launcherStyle: tile.launcherStyle } : {}),
          ...flag("wide", tile.wide),
          ...flag("hidden", tile.hidden),
        }] : [];
      }),
    })),
  };
}

function shareableTools(menu: ToolsMenuConfig, ok: Approved): ToolsMenuConfig {
  return {
    items: menu.items.flatMap((item): ToolsMenuItemConfig[] => {
      const target = shareableTarget(item.target, ok);
      return target ? [{
        id: item.id,
        target,
        ...label(item.label, ok),
        ...(typeof item.emoji === "string" && [...item.emoji].length <= 4 && !/[A-Za-z0-9]/.test(item.emoji) ? { emoji: item.emoji } : {}),
        ...(isToolsLauncherTone(item.tone) ? { tone: item.tone } : {}),
        ...flag("hidden", item.hidden),
      }] : [];
    }),
  };
}

export function buildProductDefaults(snapshot: ProductDefaultsSnapshot, current: Defaults = PRODUCT_DEFAULTS): Defaults {
  const ok = approvedValues(current);
  const globalPreferences = pickPreferences(SYNCED_GLOBAL_PREFERENCE_KEYS, snapshot.global, current.globalPreferences, ok);
  if (globalPreferences["tool-chip-colors"] !== undefined) {
    globalPreferences["tool-chip-colors"] = sanitizeToolChipColors(globalPreferences["tool-chip-colors"]);
  }
  const favorites = snapshot.favorites == null
    ? current.favorites
    : parseNavigationFavoriteTargets(snapshot.favorites).flatMap((favorite) => {
      const target = shareableTarget(favorite.target, ok);
      return target ? [{ id: favorite.id, target }] : [];
    });
  const menus = snapshot.menus ?? {};
  const rows = (menu: MenuSnapshot | undefined) => (menu?.items?.length ? menu.items : null);
  const home = rows(menus.home);
  const main = rows(menus.main);
  const tools = rows(menus.tools);
  return {
    accountPreferences: pickPreferences(SYNCED_ACCOUNT_PREFERENCE_KEYS, snapshot.account, current.accountPreferences, ok),
    globalPreferences,
    favorites,
    menus: {
      home: home ? shareableHome(savedMenu("home", deserializeHome(home), menus.home?.seenKeys), ok) : current.menus.home,
      main: main ? { items: shareableMain(savedMenu("main", deserializeMain(main), menus.main?.seenKeys).items, ok) } : current.menus.main,
      tools: tools ? shareableTools(savedMenu("tools", deserializeTools(tools), menus.tools?.seenKeys), ok) : current.menus.tools,
    },
  } as Defaults;
}

/** Object keys sorted at every level, so key order in saved JSON never shows up as a change. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedKeys((value as Record<string, unknown>)[key])]));
}

export function renderProductDefaults(defaults: Defaults): string {
  return [
    "// GENERATED by scripts/sync-product-defaults.ts (TASK-2936) from the reference",
    "// install's saved settings. Edit by changing the setting there, or by hand for",
    "// a new default; the daily sync keeps whatever the reference install shows.",
    'import type { HomeMenuConfig, MainMenuConfig, NavigationFavorite, ToolsMenuConfig } from "./navigation/types";',
    "",
    "export const PRODUCT_DEFAULTS: {",
    "  accountPreferences: Record<string, unknown>;",
    "  globalPreferences: Record<string, unknown>;",
    "  favorites: NavigationFavorite[];",
    "  menus: { home: HomeMenuConfig; main: MainMenuConfig; tools: ToolsMenuConfig };",
    `} = ${JSON.stringify(sortedKeys(defaults), null, 2)};`,
    "",
  ].join("\n");
}

function main(argv: string[]) {
  const path = argv.find((arg) => !arg.startsWith("--"));
  if (!path) { console.error("usage: sync-product-defaults.ts <snapshot.json> [--check]"); return 1; }
  const snapshot = JSON.parse(readFileSync(path, "utf8")) as ProductDefaultsSnapshot;
  const next = renderProductDefaults(buildProductDefaults(snapshot));
  if (next === readFileSync(GENERATED, "utf8")) { console.log("product defaults unchanged"); return 0; }
  if (!argv.includes("--check")) writeFileSync(GENERATED, next);
  console.log(argv.includes("--check") ? "product defaults would change" : `product defaults updated: ${GENERATED}`);
  return 3;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
