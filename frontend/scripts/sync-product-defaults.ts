/**
 * Regenerate src/lib/productDefaults.generated.ts from a reference install's
 * saved settings (TASK-2936). Run with tsx:
 *
 *   tsx scripts/sync-product-defaults.ts <snapshot.json> [--check]
 *
 * The snapshot is the JSON printed by scripts/product-defaults-snapshot.sql.
 * Only the keys listed in src/lib/productDefaults.ts are read; anything the
 * reference install never saved keeps its current default. Menus and favorites
 * are one person's own arrangement, so they are never copied: edit those
 * defaults by hand.
 *
 * Exit 0: defaults unchanged. Exit 3: the file was rewritten (or, with
 * --check, would be). Exit 1: bad input.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GAP } from "../src/app/chat/action-tiles/order";
import { isToolChipFamily, sanitizeToolChipColors } from "../src/lib/toolChipColors";
import {
  PRODUCT_DEFAULTS,
  SYNCED_ACCOUNT_PREFERENCE_KEYS,
  SYNCED_GLOBAL_PREFERENCE_KEYS,
} from "../src/lib/productDefaults";

const GENERATED = resolve(dirname(fileURLToPath(import.meta.url)), "../src/lib/productDefaults.generated.ts");

export interface ProductDefaultsSnapshot {
  account?: Record<string, string> | null;
  global?: Record<string, string> | null;
}

type Defaults = typeof PRODUCT_DEFAULTS;

// Tile keys leave the reference install only when the shipped defaults already
// carry them: a new one needs a reviewed hand edit first.
function approvedTiles(current: Defaults): Set<string> {
  const tiles = current.accountPreferences["chat-action-tile-order-v2"];
  return new Set([GAP, ...(Array.isArray(tiles) ? tiles.filter((key) => typeof key === "string") : [])]);
}

const DENSITY = new Set(["minimal", "preview", "expanded"]);

const isBool = (value: unknown) => typeof value === "boolean";
const isDensity = (value: unknown) => typeof value === "string" && DENSITY.has(value);
/** Value shapes each synced preference may take; anything else keeps the current default. */
const PREFERENCE_SHAPES: Record<string, (value: unknown, tiles: Set<string>) => boolean> = {
  "chat-action-tile-order-v2": (v, tiles) => Array.isArray(v) && v.length <= 64 && v.every((k) => typeof k === "string" && tiles.has(k)),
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
  keys: readonly string[], saved: Record<string, string> | null | undefined, current: Record<string, unknown>, tiles: Set<string>,
) {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const value = parsed(saved?.[key]);
    if (value !== undefined && PREFERENCE_SHAPES[key]?.(value, tiles)) out[key] = value;
    else if (current[key] !== undefined) out[key] = current[key];
  }
  return out;
}

export function buildProductDefaults(snapshot: ProductDefaultsSnapshot, current: Defaults = PRODUCT_DEFAULTS): Defaults {
  const tiles = approvedTiles(current);
  const globalPreferences = pickPreferences(SYNCED_GLOBAL_PREFERENCE_KEYS, snapshot.global, current.globalPreferences, tiles);
  if (globalPreferences["tool-chip-colors"] !== undefined) {
    globalPreferences["tool-chip-colors"] = sanitizeToolChipColors(globalPreferences["tool-chip-colors"]);
  }
  return {
    ...current,
    accountPreferences: pickPreferences(SYNCED_ACCOUNT_PREFERENCE_KEYS, snapshot.account, current.accountPreferences, tiles),
    globalPreferences,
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
    "// install's saved settings. Edit a preference by changing it there. Menus and",
    "// favorites are not synced: edit those by hand.",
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
