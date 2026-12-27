import { Prisma } from "@prisma/client";
import type { NavMenuItem } from "@prisma/client";
import { menuFromRows, menuItemRows, toJsonValue } from "../navigation/menuRows";
import type { MenuItemRowData } from "../navigation/menuRows";
import { isRecord, NAVIGATION_MENU_KEYS } from "@/lib/navigation/types";
import type { NavigationMenuConfig, NavigationMenuKey } from "@/lib/navigation/types";
import { parseSeenKeys } from "@/lib/navigation/unseenDefaults";
import { applyOnce } from "./applyOnce";
import { migrateSavedMenu, migrateSeenKeys } from "./menuConversions";

/** Saved menus and their revisions in the current shape; await it before reading either. */
export function savedMenusConverted(): Promise<void> {
  return applyOnce("saved-menus-current-shape", convertSavedMenus);
}

export async function convertSavedMenus(tx: Prisma.TransactionClient): Promise<void> {
  for (const menuKey of NAVIGATION_MENU_KEYS) {
    const config = await tx.navConfig.findUnique({ where: { menuKey }, include: { items: true, revisions: true } });
    if (!config) continue;
    const seenKeys = parseSeenKeys(config.seenKeys);
    const stored = menuFromRows(menuKey, config.items);
    await writeChangedRows(tx, config.items, menuItemRows(menuKey, stored),
      menuItemRows(menuKey, migrateSavedMenu(menuKey, stored, seenKeys)));
    await tx.navConfig.update({ where: { menuKey }, data: { seenKeys: migrateSeenKeys(menuKey, seenKeys) } });
    for (const revision of config.revisions) {
      const snapshot = convertedSnapshot(menuKey, revision.snapshot);
      if (snapshot) await tx.navConfigRevision.update({ where: { id: revision.id }, data: { snapshot: toJsonValue(snapshot) } });
    }
  }
}

/**
 * Only the rows a change touched. A stored row this release can't read is
 * in neither list, and stays as it is for a release that can.
 */
export async function writeChangedRows(tx: Prisma.TransactionClient, stored: NavMenuItem[], before: MenuItemRowData[], after: MenuItemRowData[]) {
  const storedById = new Map(stored.map((row) => [row.id, row]));
  const beforeById = new Map(before.map((row) => [row.id, JSON.stringify(row)]));
  const kept = new Set(after.map((row) => row.id));
  for (const row of after) {
    const old = storedById.get(row.id);
    if (!old) await tx.navMenuItem.create({ data: row });
    // A renamed page already reads under its new key, so compare the raw key too.
    else if (JSON.stringify(row) !== beforeById.get(row.id) || (row.destinationKey ?? null) !== old.destinationKey) {
      await tx.navMenuItem.update({ where: { id: row.id }, data: { ...EMPTY_COLUMNS, ...definedColumns(row) } });
    }
  }
  const removed = new Set(before.flatMap((row) => (kept.has(row.id) ? [] : [row.id])));
  // Deleting a row deletes what is stored under it, so move unread rows out first.
  for (const row of stored) {
    if (beforeById.has(row.id) || kept.has(row.id)) continue;
    let parentId = row.parentId;
    while (parentId && removed.has(parentId)) parentId = storedById.get(parentId)?.parentId ?? null;
    if (parentId !== row.parentId) await tx.navMenuItem.update({ where: { id: row.id }, data: { parentId } });
  }
  if (removed.size) await tx.navMenuItem.deleteMany({ where: { id: { in: [...removed] } } });
}

/** What a column holds when a row leaves it out. */
const EMPTY_COLUMNS = {
  parentId: null, destinationKey: null, customId: null, params: Prisma.DbNull, label: null, description: null,
  icon: null, emoji: null, tone: null, launcherStyle: null, activePath: null, layout: Prisma.DbNull,
  matchExact: false, wide: false, hidden: false,
};

function definedColumns(row: MenuItemRowData): Partial<MenuItemRowData> {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
}

/** A revision's snapshot in the current shape; null when it holds no menu. */
export function convertedSnapshot(menuKey: NavigationMenuKey, raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw) || !isRecord(raw[menuKey])) return null;
  const { seenKeys, ...stored } = raw;
  const menu = migrateSavedMenu(menuKey, stored[menuKey] as unknown as NavigationMenuConfig,
    Array.isArray(seenKeys) ? parseSeenKeys(seenKeys) : undefined);
  return { ...stored, [menuKey]: menu };
}
