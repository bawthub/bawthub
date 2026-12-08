// A stored menu as the app shows it. Pure: shared by the store and by
// scripts/sync-product-defaults.ts, which reads a reference install's rows.

import { DEFAULT_HOME_MENU } from "@/lib/navigation/home";
import { DEFAULT_MAIN_MENU } from "@/lib/navigation/main";
import { DEFAULT_TOOLS_MENU } from "@/lib/navigation/tools";
import { parseSeenKeys, withUnseenDefaults } from "@/lib/navigation/unseenDefaults";
import { migrateSavedMenu, migrateSeenKeys } from "@/lib/navigation/retireTools";
import type { NavigationMenuConfigs, NavigationMenuKey } from "@/lib/navigation/types";

export const DEFAULT_MENUS: NavigationMenuConfigs = {
  home: DEFAULT_HOME_MENU,
  main: DEFAULT_MAIN_MENU,
  tools: DEFAULT_TOOLS_MENU,
};

/** A stored menu in the current shape, with unseen defaults merged in (TASK-1347, TASK-2174). */
export function savedMenu<K extends NavigationMenuKey>(menuKey: K, stored: NavigationMenuConfigs[K], seenKeys: unknown): NavigationMenuConfigs[K] {
  const legacySeen = parseSeenKeys(seenKeys);
  return withUnseenDefaults(menuKey, migrateSavedMenu(menuKey, stored, legacySeen), DEFAULT_MENUS[menuKey] as NavigationMenuConfigs[K],
    migrateSeenKeys(menuKey, legacySeen));
}
