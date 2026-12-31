// TASK-4857: Edit Home's Pages list adds and removes plain tiles, and nothing else moves.
import assert from "node:assert/strict";
import test from "node:test";
import { menuItemRows, deserializeHome } from "../../../server/lib/navigation/menuRows";
import { NAVIGATION_CATALOG } from "./catalog";
import { newPageTile, pageOnHome, pagesMatching, pagePlace, withoutPage, withPage, type PagePlace } from "./homePages";
import { launcherLayout } from "./home";
import type { HomeMenuConfig, HomeTileConfig } from "./types";

const page = (destinationKey: string, more: Partial<HomeTileConfig> = {}): HomeTileConfig => ({ id: `t-${destinationKey}`, target: { kind: "DESTINATION", destinationKey }, ...more });
const home: HomeMenuConfig = {
  rows: [
    { id: "r1", label: "One", columns: 3, items: [page("tasks", { label: "Work" }), page("chat.bot", { target: { kind: "DESTINATION", destinationKey: "chat.bot", params: { bot: "sam" } } }), page("avatar")] },
    { id: "r2", label: "Two", columns: 2, items: [{ id: "link", target: { kind: "CUSTOM", customId: "c1" } }] },
  ],
};
const ids = (menu: HomeMenuConfig) => menu.rows.map((row) => row.items.map((tile) => tile.id));

test("a new page goes to the end of the first row, once", () => {
  const added = withPage(home, "studio", [{ tile: page("studio") }]);
  assert.deepEqual(ids(added), [["t-tasks", "t-chat.bot", "t-avatar", "t-studio"], ["link"]]);
  assert.equal(pageOnHome(added, "studio"), true);
  assert.equal(withPage(added, "studio", newPageTile("studio")), added);
});

test("removing a page leaves bot tiles and links alone, and adding it back restores its place and label", () => {
  const place = pagePlace(home, "tasks");
  const removed = withoutPage(home, "tasks");
  assert.deepEqual(ids(removed), [["t-chat.bot", "t-avatar"], ["link"]]);
  assert.deepEqual(withPage(removed, "tasks", place), home);
});

test("several pages taken off go back in order, whichever way they're checked again", () => {
  const menu: HomeMenuConfig = { rows: [{ id: "r1", label: "One", columns: 4, items: [page("chat"), page("tasks"), page("avatar"), page("studio")] }] };
  const orders = (keys: string[]): string[][] => keys.length < 2 ? [keys] : keys.flatMap((key) => orders(keys.filter((other) => other !== key)).map((rest) => [key, ...rest]));
  for (const keys of [["chat", "tasks", "avatar"], ["chat", "tasks", "avatar", "studio"]]) {
    for (const off of orders(keys)) for (const on of orders(keys)) {
      const removed = new Map<string, PagePlace>();
      let now = menu;
      for (const key of off) { removed.set(key, pagePlace(now, key, removed)); now = withoutPage(now, key); }
      for (const key of on) now = withPage(now, key, removed.get(key)!);
      assert.deepEqual(now, menu, `off ${off}, on ${on}`);
    }
  }
});

test("a page's hidden copy survives taking it off and putting it back", () => {
  const menu: HomeMenuConfig = { rows: [{ ...home.rows[0], items: [page("tasks"), page("avatar"), page("tasks", { id: "copy", hidden: true })] }] };
  assert.deepEqual(withPage(withoutPage(menu, "tasks"), "tasks", pagePlace(menu, "tasks")), menu);
});

test("a row knows how many plain tiles it has, and says when one is wide", () => {
  const tiles = (...wide: boolean[]) => wide.map((value) => ({ wide: value }));
  assert.deepEqual(launcherLayout(3, tiles(false, false, false, false)), { "data-columns": 3, "data-tiles": 4 });
  assert.deepEqual(launcherLayout(4, tiles(true, false, false, false)), { "data-columns": 4, "data-tiles": "wide" });
  assert.deepEqual(launcherLayout(4, tiles(false)), { "data-columns": 1, "data-tiles": 1 });
});

test("a bot's own chat tile doesn't count as the page", () => {
  assert.equal(pageOnHome(home, "chat.bot"), false);
  assert.deepEqual(withoutPage(home, "chat.bot"), home);
});

test("a hidden tile counts as off, and adding the page shows that tile again", () => {
  const hidden: HomeMenuConfig = { rows: [{ ...home.rows[0], items: [page("avatar", { hidden: true, label: "Me" })] }] };
  assert.equal(pageOnHome(hidden, "avatar"), false);
  const shown = withPage(hidden, "avatar", newPageTile("avatar"));
  assert.deepEqual(shown.rows[0].items.map(({ id, label, hidden: off }) => [id, label, off]), [["t-avatar", "Me", false]]);
});

test("the list leaves out pages that need a bot, and search reads names and keywords", () => {
  assert.ok(pagesMatching(NAVIGATION_CATALOG, "").every((entry) => !entry.params));
  assert.ok(pagesMatching(NAVIGATION_CATALOG, " PLAYGR ").some((entry) => entry.key === "bots.playground"));
  assert.deepEqual(pagesMatching(NAVIGATION_CATALOG, "no such page"), []);
});

test("a row saved with its old tile size reads back without it", () => {
  const rows = menuItemRows("home", home).map((row) => row.kind === "GROUP" ? { ...row, layout: { ...(row.layout as object), tileSize: "standard" } } : row);
  assert.deepEqual(deserializeHome(rows as unknown as Record<string, unknown>[]).rows.map(({ id, columns }) => ({ id, columns })), [{ id: "r1", columns: 3 }, { id: "r2", columns: 2 }]);
  assert.ok(!("tileSize" in deserializeHome(rows as unknown as Record<string, unknown>[]).rows[0]));
});
