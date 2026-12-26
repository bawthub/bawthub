// Pure tree operations for the main-menu editor (TASK-1356). Entries are links
// or groups. Depth counts links only: a top-bar link is depth 1, its children
// depth 2, theirs depth 3. A group's members sit at the group's own depth, so
// grouping never changes a link's level. Groups hold links only.

import { isMainMenuGroup } from "@/lib/navigation/types";
import type { MainMenuEntryConfig, MainMenuGroupConfig, MainMenuItemConfig } from "@/lib/navigation/types";

/** Mirrors validation's MAX_MAIN_DEPTH. */
export const MAX_LINK_DEPTH = 3;

export interface EntryRef {
  item: MainMenuEntryConfig;
  /** The link or group whose list holds this entry; null = top bar. */
  parentId: string | null;
  index: number;
  /** Link depth of this entry's list (a group's members share it). */
  depth: number;
}

export interface PlacementOption {
  value: string;
  label: string;
}

const ROOT_OPTION: PlacementOption = { value: "root", label: "Top bar" };

function childList(entry: MainMenuEntryConfig): MainMenuEntryConfig[] {
  return entry.children ?? [];
}

function isNavigationLink(entry: MainMenuEntryConfig): boolean {
  return !isMainMenuGroup(entry) && entry.target.kind === "DESTINATION" && entry.target.destinationKey === "settings.navigation";
}

/**
 * Whether the editor must keep this entry visible and undeletable, because
 * Navigation settings must stay reachable. The Navigation link itself is
 * locked; so is a group with it anywhere beneath, since validation rejects
 * Navigation under a hidden group at any depth and deleting the group
 * deletes it.
 */
export function isLockedEntry(entry: MainMenuEntryConfig | null | undefined): boolean {
  if (!entry) return false;
  if (isMainMenuGroup(entry)) return flattenLinks(entry.children).some(isNavigationLink);
  return isNavigationLink(entry);
}

/** Depth of the list inside `entry`: a link's children go one deeper, a group's members do not. */
function innerDepth(entry: MainMenuEntryConfig, depth: number): number {
  return isMainMenuGroup(entry) ? depth : depth + 1;
}

export function findEntry(items: MainMenuEntryConfig[], id: string | null, parentId: string | null = null, depth = 1): EntryRef | null {
  if (!id) return null;
  for (const [index, item] of items.entries()) {
    if (item.id === id) return { item, parentId, index, depth };
    const nested = findEntry(childList(item), id, item.id, innerDepth(item, depth));
    if (nested) return nested;
  }
  return null;
}

export function flattenEntries(items: MainMenuEntryConfig[], parentId: string | null = null, depth = 1): EntryRef[] {
  return items.flatMap((item, index) => [
    { item, parentId, index, depth },
    ...flattenEntries(childList(item), item.id, innerDepth(item, depth)),
  ]);
}

/** Every link in the menu, through groups and submenus. */
export function flattenLinks(items: MainMenuEntryConfig[]): MainMenuItemConfig[] {
  return flattenEntries(items).flatMap(({ item }) => (isMainMenuGroup(item) ? [] : [item]));
}

function withChildren<T extends MainMenuEntryConfig>(entry: T, children: MainMenuEntryConfig[]): T {
  return { ...entry, children } as T;
}

/**
 * The entries the editor shows. A page this install lacks the feature for stays
 * in the saved menu, but it is no row, no place to put anything and no step to move past.
 */
export function shownEntries(items: MainMenuEntryConfig[], isShown: (entry: MainMenuEntryConfig) => boolean): MainMenuEntryConfig[] {
  return mapChildren(items.filter(isShown), (children) => shownEntries(children, isShown));
}

/** `options` without the places `shown` (from shownEntries) leaves out. */
export function shownPlacements(options: PlacementOption[], shown: MainMenuEntryConfig[]): PlacementOption[] {
  const ids = new Set(flattenEntries(shown).map((ref) => ref.item.id));
  return options.filter((option) => option.value === ROOT_OPTION.value || ids.has(option.value));
}

function mapChildren(items: MainMenuEntryConfig[], update: (children: MainMenuEntryConfig[]) => MainMenuEntryConfig[]): MainMenuEntryConfig[] {
  return items.map((entry) => (entry.children ? withChildren(entry, update(entry.children)) : entry));
}

/** Appends `entry` to the list of `parentId` (null = top bar). */
export function insertEntry(items: MainMenuEntryConfig[], parentId: string | null, entry: MainMenuEntryConfig): MainMenuEntryConfig[] {
  if (parentId === null) return [...items, entry];
  return items.map((current) => current.id === parentId
    ? withChildren(current, [...childList(current), entry])
    : current.children ? withChildren(current, insertEntry(current.children, parentId, entry)) : current);
}

export function patchEntry(items: MainMenuEntryConfig[], id: string, patch: Partial<MainMenuItemConfig> | Partial<MainMenuGroupConfig>): MainMenuEntryConfig[] {
  return items.map((entry) => entry.id === id
    ? { ...entry, ...patch } as MainMenuEntryConfig
    : entry.children ? withChildren(entry, patchEntry(entry.children, id, patch)) : entry);
}

/** Removes `id` and everything under it. */
export function removeEntry(items: MainMenuEntryConfig[], id: string): MainMenuEntryConfig[] {
  return mapChildren(items.filter((entry) => entry.id !== id), (children) => removeEntry(children, id));
}

/** Replaces group `id` with its members, in place. */
export function ungroupEntry(items: MainMenuEntryConfig[], id: string): MainMenuEntryConfig[] {
  return mapChildren(
    items.flatMap((entry) => (entry.id === id && isMainMenuGroup(entry) ? entry.children : [entry])),
    (children) => ungroupEntry(children, id),
  );
}

export function moveEntryToParent(items: MainMenuEntryConfig[], id: string, parentId: string | null): MainMenuEntryConfig[] {
  const found = findEntry(items, id);
  if (!found || found.parentId === parentId) return items;
  return insertEntry(removeEntry(items, id), parentId, structuredClone(found.item));
}

/** Swaps `id` with its next sibling that is shown. */
export function reorderEntry(
  items: MainMenuEntryConfig[], id: string, direction: -1 | 1, isShown: (entry: MainMenuEntryConfig) => boolean = () => true,
): MainMenuEntryConfig[] {
  const index = items.findIndex((entry) => entry.id === id);
  if (index >= 0) {
    let target = index + direction;
    while (items[target] && !isShown(items[target])) target += direction;
    if (target < 0 || target >= items.length) return items;
    const next = [...items];
    [next[index], next[target]] = [next[target]!, next[index]!];
    return next;
  }
  return mapChildren(items, (children) => reorderEntry(children, id, direction, isShown));
}

/** Link levels an entry occupies: a link counts 1 plus its deepest child; a group adds none. */
export function linkHeight(entry: MainMenuEntryConfig): number {
  const below = Math.max(0, ...childList(entry).map(linkHeight));
  return isMainMenuGroup(entry) ? below : 1 + below;
}

export function entryFallbackLabel(entry: MainMenuEntryConfig): string {
  if (entry.label?.trim()) return entry.label.trim();
  if (isMainMenuGroup(entry)) return "Group";
  if (entry.target.kind === "DESTINATION") return entry.target.destinationKey;
  return "Custom link";
}

function optionFor(ref: EntryRef): PlacementOption {
  const label = entryFallbackLabel(ref.item);
  return { value: ref.item.id, label: `${"— ".repeat(ref.depth)}${isMainMenuGroup(ref.item) ? `${label} (group)` : label}` };
}

/**
 * Where an entry of `height` link levels may go. A link's list is one level
 * deeper than the link; a group's list is at the group's level. Groups may
 * not hold groups.
 */
function placementTargets(items: MainMenuEntryConfig[], height: number, isGroup: boolean, excluded: Set<string>) {
  return flattenEntries(items).filter((ref) => {
    if (excluded.has(ref.item.id)) return false;
    if (isMainMenuGroup(ref.item)) return !isGroup && ref.depth + height - 1 <= MAX_LINK_DEPTH;
    return ref.depth + height <= MAX_LINK_DEPTH;
  });
}

/** Lists a new link, or a new empty group (`forGroup`), can be added to. */
export function addPlacementOptions(items: MainMenuEntryConfig[], forGroup = false): PlacementOption[] {
  return [ROOT_OPTION, ...placementTargets(items, 1, forGroup, new Set()).map(optionFor)];
}

/** Lists the selected entry can move to, keeping every link within the depth limit. */
export function movePlacementOptions(items: MainMenuEntryConfig[], selectedId: string): PlacementOption[] {
  const selected = findEntry(items, selectedId);
  if (!selected) return [ROOT_OPTION];
  const excluded = new Set(flattenEntries([selected.item]).map((ref) => ref.item.id));
  const isGroup = isMainMenuGroup(selected.item);
  // An empty group still needs a list that can hold a link.
  const height = isGroup ? Math.max(1, linkHeight(selected.item)) : linkHeight(selected.item);
  return [ROOT_OPTION, ...placementTargets(items, height, isGroup, excluded).map(optionFor)];
}

/**
 * The add-placement value to use: `value` while it is still offered, otherwise
 * "root". A remembered group can vanish (Discard, deletion); adding into it must
 * not silently drop the entry.
 */
export function resolveAddPlacement(items: MainMenuEntryConfig[], value: string): string {
  return addPlacementOptions(items).some((option) => option.value === value) ? value : ROOT_OPTION.value;
}

export function depthLabel(depth: number): string {
  return depth === 1 ? "Top bar" : depth === 2 ? "Submenu" : "Section rail";
}
