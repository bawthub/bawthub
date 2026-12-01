// Menu config ⇄ NavMenuItem rows. Pure: no Prisma, so the round trip is
// unit-testable without a database. `store.ts` owns the transactions.

import type { Prisma } from "@prisma/client";
import { parseNavigationTarget } from "@/lib/navigation/targets";
import { isMainMenuGroup, isNavigationTone, isRecord, isToolsLauncherTone } from "@/lib/navigation/types";
import type {
  HomeMenuConfig,
  HomeRowConfig,
  HomeTileConfig,
  MainMenuConfig,
  MainMenuEntryConfig,
  MainMenuGroupConfig,
  MainMenuItemConfig,
  NavigationMenuConfig,
  NavigationMenuConfigs,
  NavigationMenuKey,
  NavigationTarget,
  ToolsMenuConfig,
  ToolsMenuItemConfig,
} from "@/lib/navigation/types";

/** A NavMenuItem row as read back from the database. */
export type MenuItemRow = Record<string, unknown>;

/** Data for one `navMenuItem.create`; parents always precede their children. */
export type MenuItemRowData = Prisma.NavMenuItemUncheckedCreateInput & { menuKey: NavigationMenuKey };

// ── Write ───────────────────────────────────────────────────────────────────

/** Target → DB columns. Shared by every menu and by shortcuts. */
export function targetColumns(target: NavigationTarget) {
  return {
    destinationKey: target.kind === "DESTINATION" ? target.destinationKey : null,
    customId: target.kind === "CUSTOM" ? target.customId : null,
    params: target.kind === "PATH" ? toJsonValue({ path: target.path })
      : target.kind === "DESTINATION" && (target.params || target.search || target.hash)
        ? toJsonValue({ ...target.params, ...(target.search ? { _search: target.search } : {}), ...(target.hash ? { _hash: target.hash } : {}) })
        : undefined,
  };
}

/** Columns common to every targeted menu item. */
function itemColumns(
  menuKey: NavigationMenuKey,
  item: { id: string; target: NavigationTarget; label?: string; description?: string; hidden?: boolean },
  parentId: string | null,
  sortOrder: number,
) {
  return {
    id: item.id,
    menuKey,
    parentId,
    kind: item.target.kind,
    ...targetColumns(item.target),
    label: trimmedOrNull(item.label),
    description: trimmedOrNull(item.description),
    hidden: Boolean(item.hidden),
    sortOrder,
  };
}

/** Every row for `menu`, parents before children. */
export function menuItemRows<K extends NavigationMenuKey>(menuKey: K, menu: NavigationMenuConfigs[K]): MenuItemRowData[];
export function menuItemRows(menuKey: NavigationMenuKey, menu: NavigationMenuConfig): MenuItemRowData[] {
  if (menuKey === "home") return homeRows(menu as HomeMenuConfig);
  if (menuKey === "main") return mainRows(menu as MainMenuConfig);
  return toolsRows(menu as ToolsMenuConfig);
}

function homeRows(home: HomeMenuConfig): MenuItemRowData[] {
  return home.rows.flatMap((row, rowIndex): MenuItemRowData[] => [
    {
      id: row.id,
      menuKey: "home",
      parentId: null,
      kind: "GROUP",
      label: row.label,
      layout: { columns: row.columns, tileSize: row.tileSize },
      sortOrder: rowIndex,
    },
    ...row.items.map((item, itemIndex) => ({
      ...itemColumns("home", item, row.id, itemIndex),
      emoji: trimmedOrNull(item.emoji),
      launcherStyle: item.launcherStyle || null,
      wide: Boolean(item.wide),
    })),
  ]);
}

/**
 * Main-menu groups (TASK-1356) are `kind: "GROUP"` rows with no target
 * columns; their members are their child rows. Builds before TASK-1356 drop
 * target-less rows, so a saved group hides its members from those builds.
 */
function mainRows(main: MainMenuConfig): MenuItemRowData[] {
  const rows: MenuItemRowData[] = [];
  const level = (entries: MainMenuEntryConfig[], parentId: string | null) => {
    for (const [sortOrder, entry] of entries.entries()) {
      if (isMainMenuGroup(entry)) {
        rows.push({
          id: entry.id,
          menuKey: "main",
          parentId,
          kind: "GROUP",
          destinationKey: null,
          customId: null,
          label: entry.label.trim(),
          description: trimmedOrNull(entry.description),
          icon: trimmedOrNull(entry.icon),
          tone: entry.tone || null,
          hidden: Boolean(entry.hidden),
          sortOrder,
        });
        level(entry.children, entry.id);
        continue;
      }
      rows.push({
        ...itemColumns("main", entry, parentId, sortOrder),
        icon: trimmedOrNull(entry.icon),
        tone: entry.tone || null,
        activePath: trimmedOrNull(entry.activePath),
        matchExact: Boolean(entry.matchExact),
        // The section shortcut (TASK-2319) rides in the existing JSON column.
        ...(entry.shortcutId ? { layout: { shortcutId: entry.shortcutId } } : {}),
      });
      if (entry.children?.length) level(entry.children, entry.id);
    }
  };
  level(main.items, null);
  return rows;
}

function toolsRows(tools: ToolsMenuConfig): MenuItemRowData[] {
  return tools.items.map((item, sortOrder) => ({
    ...itemColumns("tools", item, null, sortOrder),
    emoji: trimmedOrNull(item.emoji),
    tone: item.tone || null,
  }));
}

// ── Read ────────────────────────────────────────────────────────────────────

/** DB columns → target. Shared by every menu and by shortcuts. */
export function targetFromColumns(row: MenuItemRow, allowPath = false): NavigationTarget | null {
  if (typeof row.customId === "string" && row.customId) return parseNavigationTarget({ kind: "CUSTOM", customId: row.customId });
  if (typeof row.destinationKey === "string" && row.destinationKey) {
    const { _search, _hash, ...params } = isRecord(row.params) ? stringRecord(row.params) : {};
    return parseNavigationTarget({
      kind: "DESTINATION", destinationKey: row.destinationKey, params,
      ...(_search ? { search: _search } : {}), ...(_hash ? { hash: _hash } : {}),
    });
  }
  if (allowPath && isRecord(row.params)) return parseNavigationTarget({ kind: "PATH", path: row.params.path }, { allowPath: true });
  return null;
}

/** Fields common to every targeted menu item; null for rows without a usable target. */
function baseItem(row: MenuItemRow) {
  const target = targetFromColumns(row);
  if (!target) return null;
  return {
    id: String(row.id),
    target,
    ...optionalText(row, "label"),
    ...optionalText(row, "description"),
    ...(row.hidden ? { hidden: true as const } : {}),
  };
}

export function deserializeHome(rows: MenuItemRow[]): HomeMenuConfig {
  return {
    rows: sortedChildren(rows, null)
      .filter((row) => row.kind === "GROUP")
      .map((row): HomeRowConfig => {
        const layout = isRecord(row.layout) ? row.layout : {};
        return {
          id: String(row.id),
          label: typeof row.label === "string" ? row.label : "Menu row",
          columns: asColumns(layout.columns),
          tileSize: layout.tileSize === "compact" ? "compact" : "standard",
          items: sortedChildren(rows, String(row.id)).flatMap((tile): HomeTileConfig[] => {
            const base = baseItem(tile);
            return base ? [{
              ...base,
              ...optionalText(tile, "emoji"),
              ...optionalText(tile, "launcherStyle"),
              ...(tile.wide ? { wide: true } : {}),
            }] : [];
          }),
        };
      }),
  };
}

export function deserializeMain(rows: MenuItemRow[]): MainMenuConfig {
  const link = (row: MenuItemRow): MainMenuItemConfig | null => {
    const base = baseItem(row);
    if (!base) return null;
    const children = level(base.id, true);
    return {
      ...base,
      ...optionalText(row, "icon"),
      ...(isNavigationTone(row.tone) ? { tone: row.tone } : {}),
      ...optionalText(row, "activePath"),
      ...(row.matchExact ? { matchExact: true } : {}),
      ...(isRecord(row.layout) && typeof row.layout.shortcutId === "string" && row.layout.shortcutId ? { shortcutId: row.layout.shortcutId } : {}),
      ...(children.length ? { children } : {}),
    };
  };
  const group = (row: MenuItemRow): MainMenuGroupConfig => ({
    id: String(row.id),
    kind: "GROUP",
    label: typeof row.label === "string" && row.label ? row.label : "Group",
    ...optionalText(row, "description"),
    ...optionalText(row, "icon"),
    ...(isNavigationTone(row.tone) ? { tone: row.tone } : {}),
    ...(row.hidden ? { hidden: true as const } : {}),
    // Groups hold links only; a nested group row is dropped, as validation forbids it.
    children: sortedChildren(rows, String(row.id)).flatMap((child) => {
      if (child.kind === "GROUP") return [];
      const member = link(child);
      // A link whose destination no longer exists keeps its children in its place.
      return member ? [member] : level(String(child.id), false)
        .filter((entry): entry is MainMenuItemConfig => !("kind" in entry && entry.kind === "GROUP"));
    }),
  });
  const level = (parentId: string | null, allowGroups: boolean): MainMenuEntryConfig[] =>
    sortedChildren(rows, parentId).flatMap((row): MainMenuEntryConfig[] => {
      if (row.kind === "GROUP") return allowGroups ? [group(row)] : [];
      const item = link(row);
      // A retired destination (e.g. a removed page) is dropped, not the links nested under it.
      return item ? [item] : level(String(row.id), allowGroups);
    });
  return { items: level(null, true) };
}

export function deserializeTools(rows: MenuItemRow[]): ToolsMenuConfig {
  return {
    items: sortedChildren(rows, null).flatMap((row): ToolsMenuItemConfig[] => {
      const base = baseItem(row);
      return base ? [{
        ...base,
        ...optionalText(row, "emoji"),
        ...(isToolsLauncherTone(row.tone) ? { tone: row.tone } : {}),
      }] : [];
    }),
  };
}

function sortedChildren(rows: MenuItemRow[], parentId: string | null) {
  return rows
    .filter((row) => (row.parentId == null ? null : String(row.parentId)) === parentId)
    .sort((left, right) => Number(left.sortOrder ?? 0) - Number(right.sortOrder ?? 0));
}

// ── Small utilities ─────────────────────────────────────────────────────────

export function trimmedOrNull(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function optionalText<F extends string>(row: MenuItemRow, field: F): Partial<Record<F, string>> {
  const value = row[field];
  return typeof value === "string" && value ? { [field]: value } as Record<F, string> : {};
}

export function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value));
}

function asColumns(value: unknown): 1 | 2 | 3 | 4 {
  return value === 1 || value === 2 || value === 3 ? value : 4;
}

function stringRecord(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}
