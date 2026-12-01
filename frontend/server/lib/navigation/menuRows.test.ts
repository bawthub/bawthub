// TASK-1356: main-menu groups survive the NavMenuItem row round trip, and old
// flat menus read back unchanged.

import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_MAIN_MENU } from "@/lib/navigation/main";
import { type MainMenuConfig, type MainMenuGroupConfig } from "@/lib/navigation/types";
import { deserializeMain, menuItemRows, type MenuItemRow } from "./menuRows";

function roundTrip(menu: MainMenuConfig): MainMenuConfig {
  return deserializeMain(menuItemRows("main", menu) as MenuItemRow[]);
}

function flatMenu(): MainMenuConfig {
  // The default menu without its Avatar/Studio groups is a flat menu.
  const menu = structuredClone(DEFAULT_MAIN_MENU);
  for (const item of menu.items) {
    if (!item.children) continue;
    item.children = item.children.filter((child) => !("kind" in child && child.kind === "GROUP"));
    if (!item.children.length) delete item.children;
  }
  assert.ok(!JSON.stringify(menu).includes('"kind":"GROUP"'));
  return menu;
}

test("the grouped default menu round-trips through rows", () => {
  assert.deepEqual(roundTrip(structuredClone(DEFAULT_MAIN_MENU)), DEFAULT_MAIN_MENU);
});

test("an old flat menu round-trips unchanged", () => {
  const flat = flatMenu();
  assert.deepEqual(roundTrip(flat), flat);
});

test("group rows carry no target and keep their own appearance", () => {
  const menu: MainMenuConfig = {
    items: [{
      id: "g",
      kind: "GROUP",
      label: " Ops ",
      description: "Runbooks",
      icon: "lucide:Settings",
      tone: "amber",
      hidden: true,
      children: [{ id: "m", target: { kind: "DESTINATION", destinationKey: "ops.usage" } }],
    }],
  };
  const rows = menuItemRows("main", menu);
  assert.deepEqual(rows.map((row) => [row.id, row.parentId, row.kind]), [["g", null, "GROUP"], ["m", "g", rows[1]!.kind]]);
  assert.equal(rows[0]!.destinationKey, null);
  assert.equal(rows[0]!.customId, null);
  const back = roundTrip(menu).items[0] as MainMenuGroupConfig;
  assert.deepEqual(back, { ...(menu.items[0] as MainMenuGroupConfig), label: "Ops" });
});

test("parents are written before their children", () => {
  const rows = menuItemRows("main", structuredClone(DEFAULT_MAIN_MENU));
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.parentId) assert.ok(seen.has(row.parentId), `${row.id} written before its parent ${row.parentId}`);
    seen.add(String(row.id));
  }
});

test("a group row nested in a group is dropped on read, as validation forbids it", () => {
  const rows: MenuItemRow[] = [
    { id: "outer", parentId: null, kind: "GROUP", label: "Outer", sortOrder: 0 },
    { id: "inner", parentId: "outer", kind: "GROUP", label: "Inner", sortOrder: 0 },
    { id: "link", parentId: "outer", kind: "DESTINATION", destinationKey: "ops.usage", sortOrder: 1 },
    { id: "lost", parentId: "inner", kind: "DESTINATION", destinationKey: "settings.system", sortOrder: 0 },
  ];
  const [outer] = deserializeMain(rows).items as MainMenuGroupConfig[];
  assert.deepEqual(outer!.children.map((child) => child.id), ["link"]);
});

test("links saved under a retired destination are kept in its place", () => {
  const rows: MenuItemRow[] = [
    { id: "first", parentId: null, kind: "DESTINATION", destinationKey: "ops.usage", sortOrder: 0 },
    { id: "gone", parentId: null, kind: "DESTINATION", destinationKey: "settings.retired-page", sortOrder: 1 },
    { id: "kept", parentId: "gone", kind: "DESTINATION", destinationKey: "settings.system", sortOrder: 0 },
    { id: "last", parentId: null, kind: "DESTINATION", destinationKey: "ops.usage", sortOrder: 2 },
    { id: "group", parentId: null, kind: "GROUP", label: "Ops", sortOrder: 3 },
    { id: "gone2", parentId: "group", kind: "DESTINATION", destinationKey: "settings.retired-page", sortOrder: 0 },
    { id: "kept2", parentId: "gone2", kind: "DESTINATION", destinationKey: "settings.system", sortOrder: 0 },
  ];
  const items = deserializeMain(rows).items;
  assert.deepEqual(items.map((item) => item.id), ["first", "kept", "last", "group"]);
  assert.deepEqual((items[3] as MainMenuGroupConfig).children.map((child) => child.id), ["kept2"]);
});
