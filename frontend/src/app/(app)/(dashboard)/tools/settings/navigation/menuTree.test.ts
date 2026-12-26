// TASK-1356: editor tree operations with groups (placement, move, ungroup).

import assert from "node:assert/strict";
import test from "node:test";
import type { MainMenuEntryConfig, MainMenuGroupConfig, MainMenuItemConfig } from "@/lib/navigation/types";
import {
  addPlacementOptions,
  findEntry,
  flattenLinks,
  isLockedEntry,
  linkHeight,
  moveEntryToParent,
  movePlacementOptions,
  removeEntry,
  reorderEntry,
  resolveAddPlacement,
  shownEntries,
  shownPlacements,
  ungroupEntry,
} from "./menuTree";

const link = (id: string, children?: MainMenuEntryConfig[]): MainMenuItemConfig => ({
  id,
  target: { kind: "DESTINATION", destinationKey: `k.${id}` },
  ...(children ? { children } : {}),
});
const group = (id: string, children: MainMenuItemConfig[]): MainMenuGroupConfig => ({ id, kind: "GROUP", label: id, children });

/** top(1) > sub(2) > [grp: leaf(3), leaf2(3)]; plus top-level group tg: solo(1). */
function tree(): MainMenuEntryConfig[] {
  return [
    link("top", [link("sub", [group("grp", [link("leaf"), link("leaf2")])])]),
    group("tg", [link("solo")]),
    link("other"),
  ];
}

const values = (options: Array<{ value: string }>) => options.map((option) => option.value);

test("group members share the group's link depth", () => {
  const items = tree();
  assert.equal(findEntry(items, "grp")?.depth, 3);
  assert.equal(findEntry(items, "leaf")?.depth, 3);
  assert.equal(findEntry(items, "leaf")?.parentId, "grp");
  assert.equal(findEntry(items, "solo")?.depth, 1);
  assert.deepEqual(flattenLinks(items).map((item) => item.id), ["top", "sub", "leaf", "leaf2", "solo", "other"]);
});

test("link height ignores groups", () => {
  const items = tree();
  assert.equal(linkHeight(items[0]!), 3);
  assert.equal(linkHeight(items[1]!), 1);
  assert.equal(linkHeight(group("empty", [])), 0);
});

test("a new link can go into any list with room; a new group never into a group", () => {
  const items = tree();
  // leaf/leaf2 are depth 3: their lists would be depth 4. grp's own list is depth 3, so it's allowed.
  assert.deepEqual(values(addPlacementOptions(items)), ["root", "top", "sub", "grp", "tg", "solo", "other"]);
  assert.deepEqual(values(addPlacementOptions(items, true)), ["root", "top", "sub", "solo", "other"]);
});

test("move options keep every link within three levels and exclude the entry's own subtree", () => {
  const items = tree();
  // "top" is 3 levels tall: it fits only at level 1 — the root, or the top-level group (groups add no level).
  assert.deepEqual(values(movePlacementOptions(items, "top")), ["root", "tg"]);
  // A group holding single links (height 1) can go anywhere a link can, except into a group.
  assert.deepEqual(values(movePlacementOptions(items, "tg")), ["root", "top", "sub", "other"]);
  // A plain link can join a group.
  assert.ok(values(movePlacementOptions(items, "other")).includes("tg"));
  assert.ok(values(movePlacementOptions(items, "other")).includes("grp"));
});

test("moving a link into and out of a group", () => {
  let items = moveEntryToParent(tree(), "other", "tg");
  assert.deepEqual((items[1] as MainMenuGroupConfig).children.map((child) => child.id), ["solo", "other"]);
  items = moveEntryToParent(items, "leaf", null);
  assert.deepEqual(items.map((entry) => entry.id), ["top", "tg", "leaf"]);
  assert.equal(findEntry(items, "leaf")?.depth, 1);
});

test("ungroup puts members in the group's place; delete removes them", () => {
  const ungrouped = ungroupEntry(tree(), "grp");
  assert.deepEqual(findEntry(ungrouped, "sub")?.item.children?.map((child) => child.id), ["leaf", "leaf2"]);
  const top = ungroupEntry(tree(), "tg");
  assert.deepEqual(top.map((entry) => entry.id), ["top", "solo", "other"]);
  const removed = removeEntry(tree(), "grp");
  assert.equal(findEntry(removed, "leaf"), null);
  // Ungrouping a link id is a no-op.
  assert.deepEqual(ungroupEntry(tree(), "other"), tree());
});

test("a group with Navigation anywhere beneath it is locked; a link is locked only as Navigation itself", () => {
  const nav: MainMenuItemConfig = { id: "nav", target: { kind: "DESTINATION", destinationKey: "settings.navigation" } };
  // Settings → Personal → Navigation, moved into a top-level group.
  const settings = link("settings", [group("personal", [nav])]);
  const outer = group("outer", [settings]);
  assert.equal(isLockedEntry(outer), true);
  assert.equal(isLockedEntry(group("personal", [nav])), true);
  assert.equal(isLockedEntry(nav), true);
  assert.equal(isLockedEntry(settings), false);
  assert.equal(isLockedEntry(group("tg", [link("solo")])), false);
  assert.equal(isLockedEntry(null), false);
});

test("reorder moves within the entry's own list, including inside a group", () => {
  const items = reorderEntry(tree(), "leaf2", -1);
  assert.deepEqual((findEntry(items, "grp")?.item as MainMenuGroupConfig).children.map((child) => child.id), ["leaf2", "leaf"]);
  assert.deepEqual(reorderEntry(tree(), "tg", -1).map((entry) => entry.id), ["tg", "top", "other"]);
  assert.deepEqual(reorderEntry(tree(), "top", -1).map((entry) => entry.id), ["top", "tg", "other"]);
});

test("TASK-2227: a vanished add placement falls back to the top bar", () => {
  const items = tree();
  assert.equal(resolveAddPlacement(items, "tg"), "tg");
  assert.equal(resolveAddPlacement(items, "root"), "root");
  assert.equal(resolveAddPlacement(removeEntry(items, "tg"), "tg"), "root");
  assert.equal(resolveAddPlacement(items, "group-from-discarded-draft"), "root");
});

test("a page this install lacks is no row, no placement and no step in a move, but stays saved", () => {
  const items: MainMenuEntryConfig[] = [link("ops", [link("approvals"), link("services", [link("log")]), link("schedules"), link("usage")]), link("last")];
  const isShown = (entry: MainMenuEntryConfig) => entry.id !== "services";
  const shown = shownEntries(items, isShown);
  assert.deepEqual(flattenLinks(shown).map((item) => item.id), ["ops", "approvals", "schedules", "usage", "last"]);
  assert.deepEqual(values(shownPlacements(addPlacementOptions(items), shown)), ["root", "ops", "approvals", "schedules", "usage", "last"]);
  assert.ok(!values(shownPlacements(movePlacementOptions(items, "last"), shown)).includes("services"));
  const order = (next: MainMenuEntryConfig[]) => next[0]!.children!.map((entry) => entry.id);
  assert.deepEqual(order(reorderEntry(items, "schedules", -1, isShown)), ["schedules", "services", "approvals", "usage"]);
  assert.deepEqual(order(reorderEntry(items, "approvals", 1, isShown)), ["schedules", "services", "approvals", "usage"]);
  assert.deepEqual(order(reorderEntry(items, "approvals", -1, isShown)), order(items));
});
