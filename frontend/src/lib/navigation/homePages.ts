// Pages on Home as plain tiles: what Edit Home's Pages list adds and removes.
import { randomUuid } from "@/lib/randomUuid";
import { navigationTargetIdentity } from "./targets";
import type { HomeMenuConfig, HomeTileConfig, NavigationDestinationDefinition } from "./types";

/** The pages a menu can hold, narrowed by a search. Pages that need a bot or an id have no link of their own. */
export function pagesMatching(catalog: readonly NavigationDestinationDefinition[], search: string): NavigationDestinationDefinition[] {
  const term = search.trim().toLowerCase();
  return catalog.filter((entry) => !entry.params
    && (!term || [entry.label, entry.description, entry.key, ...entry.keywords].some((value) => value.toLowerCase().includes(term))));
}

const pageIdentity = (key: string) => navigationTargetIdentity({ kind: "DESTINATION", destinationKey: key });
const isPage = (tile: HomeTileConfig, key: string) => navigationTargetIdentity(tile.target) === pageIdentity(key);

export function pageOnHome(home: HomeMenuConfig, key: string): boolean {
  return home.rows.some((row) => row.items.some((tile) => !tile.hidden && isPage(tile, key)));
}

/** A page's tiles (a hidden copy included), each with its row and that row's order, so they can go back. */
export type PagePlace = { tile: HomeTileConfig; rowId?: string; order?: string[] }[];

export const newPageTile = (key: string): PagePlace => [{ tile: { id: `tile-${randomUuid()}`, target: { kind: "DESTINATION", destinationKey: key } } }];

/** Where a page's tiles are now, with the person's own label and picture. `removed` pages still count in the order. */
export function pagePlace(home: HomeMenuConfig, key: string, removed: ReadonlyMap<string, PagePlace> = new Map()): PagePlace {
  const whole = [...removed].reduce((menu, [other, place]) => other === key ? menu : withPage(menu, other, place), home);
  return whole.rows.flatMap((row) => row.items.filter((tile) => isPage(tile, key))
    .map((tile) => ({ tile, rowId: row.id, order: row.items.map(({ id }) => id) })));
}

/** `items` with `tile` after its nearest earlier neighbor in `order`, else before its nearest later one, else last. */
function insertInOrder(items: readonly HomeTileConfig[], tile: HomeTileConfig, order: readonly string[]): HomeTileConfig[] {
  const at = order.indexOf(tile.id);
  const indexOf = (id: string) => items.findIndex((item) => item.id === id);
  const earlier = order.slice(0, Math.max(at, 0)).reverse().map(indexOf).find((index) => index >= 0);
  const later = order.slice(at + 1).map(indexOf).find((index) => index >= 0);
  const to = earlier !== undefined ? earlier + 1 : later ?? items.length;
  return [...items.slice(0, to), tile, ...items.slice(to)];
}

/** `home` with a page's tiles at `place`. One that is already there stays put, unhidden. */
export function withPage(home: HomeMenuConfig, key: string, place: PagePlace): HomeMenuConfig {
  if (pageOnHome(home, key)) return home;
  if (home.rows.some((row) => row.items.some((tile) => isPage(tile, key)))) {
    return { rows: home.rows.map((row) => ({ ...row, items: row.items.map((tile) => isPage(tile, key) ? { ...tile, hidden: false } : tile) })) };
  }
  return place.reduce((menu, { tile, rowId, order = [] }) => {
    const target = menu.rows.find((row) => row.id === rowId) ?? menu.rows[0];
    return { rows: menu.rows.map((row) => row === target ? { ...row, items: insertInOrder(row.items, tile, order) } : row) };
  }, home);
}

/** `home` without a page's tiles. Bot tiles, links and other pages keep their places. */
export function withoutPage(home: HomeMenuConfig, key: string): HomeMenuConfig {
  return { rows: home.rows.map((row) => ({ ...row, items: row.items.filter((tile) => !isPage(tile, key)) })) };
}
