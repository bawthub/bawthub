import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_HOME_MENU } from "./home";
import { DEFAULT_MAIN_MENU } from "./main";
import { DEFAULT_TOOLS_MENU } from "./tools";
import { isMainMenuGroup, type MainMenuConfig, type MainMenuEntryConfig, type MainMenuItemConfig, type ToolsMenuConfig } from "./types";
import { currentSeenKeys, parseSeenKeys, withUnseenDefaults } from "./unseenDefaults";

const dest = (destinationKey: string) => ({ kind: "DESTINATION" as const, destinationKey });
/** An entry's destination key, or "group:<id>" for a group. */
const keyOf = (entry: MainMenuEntryConfig) =>
  isMainMenuGroup(entry) ? `group:${entry.id}` : entry.target.kind === "DESTINATION" ? entry.target.destinationKey : "";
const childIds = (menu: MainMenuConfig, parentId: string) =>
  menu.items.find((item) => item.id === parentId)?.children?.map((child) => child.id);

/** The default main menu as saved before `key` existed: the item removed, the key unseen. */
function savedWithout(key: string): { saved: MainMenuConfig; seen: string[] } {
  const drop = (items: MainMenuEntryConfig[]): MainMenuEntryConfig[] =>
    items
      .filter((item) => keyOf(item) !== key)
      .map((item) => (item.children ? { ...item, children: drop(item.children) } as MainMenuEntryConfig : item));
  return {
    saved: { items: drop(structuredClone(DEFAULT_MAIN_MENU.items)) },
    seen: currentSeenKeys().filter((seenKey) => seenKey !== key),
  };
}

test("an unseen default lands after its default predecessor, without touching the input", () => {
  const { saved, seen } = savedWithout("tasks.board");
  const before = structuredClone(saved);
  const merged = withUnseenDefaults("main", saved, DEFAULT_MAIN_MENU, seen);
  assert.deepEqual(childIds(merged, "main-tasks"), childIds(DEFAULT_MAIN_MENU, "main-tasks"));
  assert.deepEqual(saved, before);
});

test("an admin's own order is kept; the new item follows its predecessor wherever it now sits", () => {
  const { saved, seen } = savedWithout("tasks.board");
  const tasks = saved.items.find((item) => item.id === "main-tasks") as MainMenuItemConfig;
  const allIndex = tasks.children!.findIndex((child) => child.id === "main-tasks-all");
  const [all] = tasks.children!.splice(allIndex, 1);
  tasks.children!.unshift(all);
  const merged = withUnseenDefaults("main", saved, DEFAULT_MAIN_MENU, seen);
  const ids = childIds(merged, "main-tasks")!;
  assert.deepEqual(ids.slice(0, 2), ["main-tasks-all", "main-tasks-board"]);
});

test("seen keys are left alone, so a removed destination stays removed", () => {
  const { saved } = savedWithout("tasks.board");
  const merged = withUnseenDefaults("main", saved, DEFAULT_MAIN_MENU, currentSeenKeys());
  assert.equal(merged, saved);
});

test("an unseen destination already in the menu (any id) is not added twice", () => {
  const { saved, seen } = savedWithout("tasks.board");
  saved.items.find((item) => item.id === "main-tasks")!.children!.push({ id: "custom-board", target: dest("tasks.board") });
  const merged = withUnseenDefaults("main", saved, DEFAULT_MAIN_MENU, seen);
  const boards = childIds(merged, "main-tasks")!.filter((id) => id.includes("board"));
  assert.deepEqual(boards, ["custom-board"]);
});

test("an unseen item whose parent was removed is skipped", () => {
  const { saved, seen } = savedWithout("tasks.board");
  saved.items = saved.items.filter((item) => item.id !== "main-tasks");
  const merged = withUnseenDefaults("main", saved, DEFAULT_MAIN_MENU, seen);
  assert.ok(!JSON.stringify(merged).includes("tasks.board"));
});

test("flat and row menus merge the same way", () => {
  const firstTool = DEFAULT_TOOLS_MENU.items[0];
  const tools: ToolsMenuConfig = { items: DEFAULT_TOOLS_MENU.items.slice(1) };
  const firstKey = firstTool.target.kind === "DESTINATION" ? firstTool.target.destinationKey : "";
  const mergedTools = withUnseenDefaults(
    "tools",
    tools,
    DEFAULT_TOOLS_MENU,
    currentSeenKeys().filter((key) => key !== firstKey),
  );
  assert.deepEqual(mergedTools.items.map((item) => item.id), DEFAULT_TOOLS_MENU.items.map((item) => item.id));

  const home = structuredClone(DEFAULT_HOME_MENU);
  const removed = home.rows[0].items.splice(2, 1)[0];
  const removedKey = removed.target.kind === "DESTINATION" ? removed.target.destinationKey : "";
  const mergedHome = withUnseenDefaults("home", home, DEFAULT_HOME_MENU, currentSeenKeys().filter((key) => key !== removedKey));
  assert.deepEqual(mergedHome.rows[0].items.map((item) => item.id), DEFAULT_HOME_MENU.rows[0].items.map((item) => item.id));
});

test("seenKeys JSON that is not a string list counts as nothing seen", () => {
  assert.deepEqual(parseSeenKeys(null), []);
  assert.deepEqual(parseSeenKeys({ a: 1 }), []);
  assert.deepEqual(parseSeenKeys(["a", 2, "b"]), []);
  assert.deepEqual(parseSeenKeys(["a", "b"]), ["a", "b"]);
});

/** Every destination key in a main menu, nested ones included, in order. */
function mainKeys(items: MainMenuEntryConfig[]): string[] {
  return items.flatMap((item) => [
    keyOf(item),
    ...mainKeys(item.children ?? []),
  ]);
}

/** The default main menu saved before the Studio group existed. */
function savedWithoutStudio(): MainMenuConfig {
  const saved = structuredClone(DEFAULT_MAIN_MENU);
  saved.items = saved.items.filter((item) => item.id !== "main-studio");
  return saved;
}

test("an unseen parent arrives with its unseen children", () => {
  const seen = currentSeenKeys().filter((key) => !key.startsWith("studio"));
  const merged = withUnseenDefaults("main", savedWithoutStudio(), DEFAULT_MAIN_MENU, seen);
  assert.deepEqual(mainKeys(merged.items), mainKeys(DEFAULT_MAIN_MENU.items));
});

test("an unseen parent brings back no seen child and no second copy of a moved one", () => {
  const saved = savedWithoutStudio();
  // The admin moved Image under Ops and removed Video; only the group itself is new.
  saved.items.find((item) => item.id === "main-ops")!.children!.push({ id: "moved-image", target: dest("studio.image") });
  const seen = currentSeenKeys().filter((key) => key !== "studio" && key !== "studio.image");
  const merged = withUnseenDefaults("main", saved, DEFAULT_MAIN_MENU, seen);
  const keys = mainKeys(merged.items);
  assert.equal(keys.filter((key) => key === "studio.image").length, 1);
  assert.equal(keys.filter((key) => key === "studio.video").length, 0);
  assert.deepEqual(merged.items.find((item) => item.id === "main-studio")?.children, []);
});

test("a parent sharing its destination with its own child keeps that child", () => {
  const saved = structuredClone(DEFAULT_MAIN_MENU);
  saved.items = saved.items.filter((item) => item.id !== "main-tasks");
  const seen = currentSeenKeys().filter((key) => !key.startsWith("tasks"));
  const merged = withUnseenDefaults("main", saved, DEFAULT_MAIN_MENU, seen);
  assert.deepEqual(childIds(merged, "main-tasks"), childIds(DEFAULT_MAIN_MENU, "main-tasks"));
});
