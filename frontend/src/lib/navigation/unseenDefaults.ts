import { NAVIGATION_CATALOG } from "./catalog";
import { DEFAULT_MAIN_MENU } from "./main";
import { CHAT_MODES_MIGRATION_SEEN_KEY } from "./chatModes";
import type {
  HomeMenuConfig,
  MainMenuConfig,
  NavigationMenuConfigs,
  NavigationMenuKey,
  NavigationTarget,
  ToolsMenuConfig,
} from "./types";

// A saved menu is a snapshot: a destination added to the catalog (and to a
// default menu) after the save never reaches it. Each saved menu records the
// catalog keys that existed when it was saved (`NavConfig.seenKeys`); keys it
// has not seen are merged in at read time, at their default position, without
// writing anything (TASK-1347). Once a menu is saved again, every key counts
// as seen, so an admin who removes a new destination keeps it removed.
//
// Default main-menu groups (TASK-1356) follow the same contract under a
// `group:<id>` key: an unseen default group is wrapped around the saved
// entries that match its members, and once saved it is never re-added.

const GROUP_KEY_PREFIX = "group:";

/** The seen-key for a default main-menu group; never collides with a catalog key. */
export function groupSeenKey(groupId: string): string {
  return `${GROUP_KEY_PREFIX}${groupId}`;
}

/**
 * Marks a saved main menu as already carrying the one-time TASK-2174 layout
 * (applyFinalLayout + applyLayoutMoves). Any save writes it, so later admin
 * moves of those rows are not undone on read.
 */
export const LAYOUT_MIGRATION_SEEN_KEY = "migration:task-2174-layout";

/** The catalog keys and default group keys a menu has now seen; written on every menu save. */
export function currentSeenKeys(): string[] {
  return [
    LAYOUT_MIGRATION_SEEN_KEY,
    CHAT_MODES_MIGRATION_SEEN_KEY,
    ...NAVIGATION_CATALOG.map((entry) => entry.key),
    ...mainLevels(DEFAULT_MAIN_MENU).flatMap((level) =>
      level.items.filter(isGroupLike).map((group) => groupSeenKey(group.id)),
    ),
  ];
}

/**
 * `NavConfig.seenKeys` is JSON. Anything that is not a list of strings counts
 * as none seen, including a list with one bad entry: keeping its strings would
 * trust a corrupt record and could hide a new destination for good.
 */
export function parseSeenKeys(value: unknown): string[] {
  return Array.isArray(value) && value.every((key) => typeof key === "string") ? value : [];
}

interface MenuItemLike {
  id: string;
  /** Absent on main-menu groups. */
  target?: NavigationTarget;
  kind?: "GROUP";
  /** Only main-menu entries nest. */
  children?: MenuItemLike[];
}

/** One sibling list in a menu; `parentId` names the list (null = top level). */
interface Level {
  parentId: string | null;
  items: MenuItemLike[];
}

type LevelReader<K extends NavigationMenuKey> = (menu: NavigationMenuConfigs[K]) => Level[];

/** Every sibling list in the main menu, including each group's member list. */
function mainLevels(menu: MainMenuConfig): Level[] {
  const levels: Level[] = [];
  const walk = (items: MenuItemLike[], parentId: string | null) => {
    levels.push({ parentId, items });
    for (const item of items) if (item.children) walk(item.children, item.id);
  };
  walk(menu.items, null);
  return levels;
}

const LEVELS: { [K in NavigationMenuKey]: LevelReader<K> } = {
  home: (menu: HomeMenuConfig) => menu.rows.map((row) => ({ parentId: row.id, items: row.items })),
  main: mainLevels,
  tools: (menu: ToolsMenuConfig) => [{ parentId: null, items: menu.items }],
};

function isGroupLike(item: MenuItemLike): boolean {
  return item.kind === "GROUP";
}

function destinationKeyOf(item: MenuItemLike): string | null {
  return item.target?.kind === "DESTINATION" ? item.target.destinationKey : null;
}

/**
 * `saved` plus every default item whose destination the saved menu has not
 * seen, placed after its nearest preceding default sibling (or first in its
 * list). An item is skipped when its list no longer exists in the saved menu,
 * or when its id or destination is already there. Returns a new menu.
 *
 * For the main menu, unseen default groups are applied first (see
 * `wrapUnseenGroups`), so a new destination that belongs in a group lands in it.
 */
export function withUnseenDefaults<K extends NavigationMenuKey>(
  menuKey: K,
  saved: NavigationMenuConfigs[K],
  defaults: NavigationMenuConfigs[K],
  seenKeys: readonly string[],
): NavigationMenuConfigs[K] {
  const levels = LEVELS[menuKey] as LevelReader<K>;
  const seen = new Set(seenKeys);
  const unseenGroups = menuKey === "main"
    ? mainLevels(defaults as MainMenuConfig).flatMap((level) =>
      level.items.flatMap((item) => isGroupLike(item) && !seen.has(groupSeenKey(item.id)) ? [{ level, group: item }] : []))
    : [];
  const unseen = levels(defaults).flatMap((level) =>
    level.items.flatMap((item, index) => {
      const key = destinationKeyOf(item);
      return key && !seen.has(key) ? [{ level, item, index }] : [];
    }),
  );
  if (unseen.length === 0 && unseenGroups.length === 0) return saved;

  const merged = structuredClone(saved);
  if (unseenGroups.length) wrapUnseenGroups(merged as MainMenuConfig, unseenGroups);
  if (unseen.length === 0) return merged;

  const mergedLevels = levels(merged);
  const ids = new Set(mergedLevels.flatMap((level) => level.items.map((item) => item.id)));
  const keys = new Set(mergedLevels.flatMap((level) => level.items.map(destinationKeyOf)));
  // An item may be added only if its destination is unseen and neither its id
  // nor its destination is anywhere in the menu yet. The same test runs on
  // every descendant of an added item, so an unseen parent never brings back
  // a seen child the admin removed, nor a second copy of one they moved.
  const addable = (item: MenuItemLike) => {
    const key = destinationKeyOf(item);
    return key !== null && !seen.has(key) && !ids.has(item.id) && !keys.has(key);
  };
  const addableCopy = (item: MenuItemLike): MenuItemLike => {
    const copy = { ...item };
    if (item.children) copy.children = item.children.filter(addable).map(addableCopy);
    return copy;
  };
  const record = (item: MenuItemLike) => {
    ids.add(item.id);
    keys.add(destinationKeyOf(item));
    item.children?.forEach(record);
  };
  for (const { level, item, index } of unseen) {
    if (!addable(item)) continue;
    const target = mergedLevels.find((candidate) => candidate.parentId === level.parentId);
    if (!target) continue;
    const predecessors = level.items.slice(0, index).reverse();
    const after = predecessors
      .map((sibling) => target.items.findIndex((existing) => existing.id === sibling.id))
      .find((position) => position >= 0);
    // Checked against the menu as it stood before this item, so a child that
    // shares its parent's destination (e.g. a "Menu" link) still comes along.
    const copy = structuredClone(addableCopy(item));
    target.items.splice(after === undefined ? 0 : after + 1, 0, copy);
    record(copy);
  }
  return merged;
}

/**
 * Wraps each unseen default group around the saved entries that match its
 * members (same id or destination), in the list the group belongs to. The
 * group takes the first matched entry's position; members keep their saved
 * order and overrides. A group is skipped when its list is gone, its id is
 * already used, or no member is still in that list (an admin who moved every
 * member elsewhere gets no empty group). Mutates `menu`.
 */
function wrapUnseenGroups(menu: MainMenuConfig, groups: Array<{ level: Level; group: MenuItemLike }>) {
  for (const { level, group } of groups) {
    const levels = mainLevels(menu);
    if (levels.some((candidate) => candidate.items.some((item) => item.id === group.id))) continue;
    const target = levels.find((candidate) => candidate.parentId === level.parentId);
    if (!target) continue;
    const memberIds = new Set((group.children ?? []).map((member) => member.id));
    const memberKeys = new Set((group.children ?? []).map(destinationKeyOf).filter((key) => key !== null));
    const isMember = (item: MenuItemLike) => {
      if (isGroupLike(item)) return false;
      const key = destinationKeyOf(item);
      return memberIds.has(item.id) || (key !== null && memberKeys.has(key));
    };
    const first = target.items.findIndex(isMember);
    if (first < 0) continue;
    const members = target.items.filter(isMember);
    const wrapped: MenuItemLike = { ...group, children: members };
    const rest = target.items.filter((item) => !isMember(item));
    const before = target.items.slice(0, first).filter((item) => !isMember(item)).length;
    rest.splice(before, 0, wrapped);
    target.items.splice(0, target.items.length, ...rest);
  }
}
