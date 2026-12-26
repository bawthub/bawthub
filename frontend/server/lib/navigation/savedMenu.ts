// A stored menu as the app shows it. Pure, so it can be tested without a database.

import { currentDestinationKey, destinationByKey } from "@/lib/navigation/catalog";
import { DEFAULT_HOME_MENU } from "@/lib/navigation/home";
import { DEFAULT_MAIN_MENU } from "@/lib/navigation/main";
import { parseSeenKeys, withUnseenDefaults } from "@/lib/navigation/unseenDefaults";
import { isRecord } from "@/lib/navigation/types";
import type { NavigationMenuConfigs, NavigationMenuKey, NavigationTarget } from "@/lib/navigation/types";

export const DEFAULT_MENUS: NavigationMenuConfigs = {
  home: DEFAULT_HOME_MENU,
  main: DEFAULT_MAIN_MENU,
};

/** A stored menu with the defaults it has not seen yet merged in (TASK-1347). */
export function savedMenu<K extends NavigationMenuKey>(menuKey: K, stored: NavigationMenuConfigs[K], seenKeys: unknown): NavigationMenuConfigs[K] {
  return withUnseenDefaults(menuKey, stored, DEFAULT_MENUS[menuKey] as NavigationMenuConfigs[K], parseSeenKeys(seenKeys));
}

/** Links to pages that no longer exist are dropped; what was nested under them stays. */
function withoutRemovedPages<E extends { target?: NavigationTarget; children?: readonly unknown[] }>(entries: readonly E[]): E[] {
  return entries.flatMap((entry) => {
    const children = entry.children && withoutRemovedPages(entry.children as E[]);
    if (entry.target?.kind === "DESTINATION" && !destinationByKey(currentDestinationKey(entry.target.destinationKey))) return children ?? [];
    return [children ? { ...entry, children } : entry];
  });
}

/** A stored revision as a save request, without links to pages removed since it was saved. */
export function restorableSnapshot(menuKey: NavigationMenuKey, snapshot: unknown, expectedVersion: number): Record<string, unknown> | null {
  if (!isRecord(snapshot)) return null;
  const saved = snapshot[menuKey];
  if (!isRecord(saved)) return { ...snapshot, expectedVersion };
  const menu = saved as unknown as NavigationMenuConfigs[typeof menuKey];
  const current = "rows" in menu
    ? { ...menu, rows: menu.rows.map((row) => ({ ...row, items: withoutRemovedPages(row.items) })) }
    : { ...menu, items: withoutRemovedPages<{ target?: NavigationTarget; children?: readonly unknown[] }>(menu.items) };
  return { ...snapshot, [menuKey]: current, expectedVersion };
}
