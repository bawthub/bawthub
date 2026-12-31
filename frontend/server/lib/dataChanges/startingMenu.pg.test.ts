// TASK-4027: a new starting Home and no pins, for new installs only. Real
// migrations; set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_HOME_MENU } from "@/lib/navigation/home";
import { DEFAULT_MAIN_MENU } from "@/lib/navigation/main";
import type { HomeMenuConfig, MainMenuEntryConfig } from "@/lib/navigation/types";
import { currentSeenKeys, withUnseenDefaults } from "@/lib/navigation/unseenDefaults";
import { savedMenu } from "../navigation/savedMenu";
import { menuFromRows, menuItemRows } from "../navigation/menuRows";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: typeof import("../prisma")["prisma"];
let change: typeof import("./startingMenu");
let store: typeof import("../navigation/store");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4027");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
  change = await import("./startingMenu");
  store = await import("../navigation/store");
});
after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  await db?.close();
});
beforeEach(async () => {
  if (skip) return;
  await prisma.navConfig.deleteMany();
  await prisma.userPreference.deleteMany();
});

const saveHome = async (menu: HomeMenuConfig, seenKeys: unknown) => {
  await prisma.navConfig.create({ data: { menuKey: "home", version: 5, seenKeys: seenKeys as string[] } });
  for (const data of menuItemRows("home", menu)) await prisma.navMenuItem.create({ data });
};
const shownHome = async () => {
  const config = await prisma.navConfig.findUniqueOrThrow({
    where: { menuKey: "home" }, include: { items: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] } },
  });
  return { version: config.version, home: savedMenu("home", menuFromRows("home", config.items), config.seenKeys) };
};

test("an existing Home shows the same tiles after the change, whatever it had seen", { skip }, async () => {
  const mine = structuredClone(change.EARLIER_HOME);
  mine.rows[0]!.items = [
    { id: "my-ops", target: { kind: "DESTINATION", destinationKey: "ops" }, label: "Mine" },
    mine.rows[0]!.items[0]!,
  ];
  const ownRow = structuredClone(mine);
  ownRow.rows[0]!.id = "my-row";
  for (const menu of [change.EARLIER_HOME, mine, ownRow]) {
    for (const seen of [currentSeenKeys(), ["home", "tasks", "avatar"], [], null]) {
      await prisma.navConfig.deleteMany();
      await saveHome(menu, seen ?? {});
      const shownBefore = withUnseenDefaults("home", menu, change.EARLIER_HOME, seen ?? []);
      await prisma.$transaction(change.keepStartingMenu);
      assert.deepEqual(await shownHome(), { version: 5, home: shownBefore }, JSON.stringify(seen));
    }
  }
});

test("a filled-in tile never replaces a stored row with its id that this release can't read", { skip }, async () => {
  const menu = structuredClone(change.EARLIER_HOME);
  const [campus, avatar] = menu.rows[0]!.items.splice(1);
  await saveHome(menu, ["home", "tasks"]);
  // One in this Home, one in the main menu.
  await prisma.navConfig.create({ data: { menuKey: "main", seenKeys: currentSeenKeys() } });
  await prisma.navMenuItem.createMany({ data: [
    { id: campus!.id, menuKey: "home", parentId: menu.rows[0]!.id, kind: "DESTINATION", destinationKey: "no.such.page", label: "Mine", sortOrder: 9 },
    { id: avatar!.id, menuKey: "main", kind: "DESTINATION", destinationKey: "chat", label: "Mine", sortOrder: 0 },
  ] });
  const taken = { where: { label: "Mine" }, orderBy: { sortOrder: "asc" as const } };
  const rowsBefore = await prisma.navMenuItem.findMany(taken);
  await prisma.$transaction(change.keepStartingMenu);
  assert.deepEqual(await prisma.navMenuItem.findMany(taken), rowsBefore);
  const { home } = await shownHome();
  assert.deepEqual(home.rows[0]!.items.map((tile) => tile.target), change.EARLIER_HOME.rows[0]!.items.map((tile) => tile.target));
});

test("people on an existing install keep the pins they see; saved ones are untouched", { skip }, async () => {
  await saveHome(change.EARLIER_HOME, currentSeenKeys());
  await prisma.userPreference.createMany({ data: [
    { entityId: "alex", key: "chat-tool-wrap", value: "true" },
    { entityId: "sam", key: "nav_favorites", value: "[]" },
    { entityId: "_global", key: "tool-header-outline", value: "true" },
  ] });
  await prisma.$transaction(change.keepStartingMenu);
  const rows = await prisma.userPreference.findMany({ where: { key: "nav_favorites" }, orderBy: { entityId: "asc" } });
  assert.deepEqual(rows.map((row) => [row.entityId, JSON.parse(row.value)]), [["alex", change.EARLIER_PINS], ["sam", []]]);
});

test("a new install starts with the new Home and no pins", { skip }, async () => {
  await prisma.dataChange.deleteMany();
  const payload = await store.loadNavigationPayload("alex");
  assert.deepEqual(payload.home, DEFAULT_HOME_MENU);
  assert.deepEqual(payload.favorites, []);
  assert.equal(await prisma.dataChange.count({ where: { name: "starting-menu-kept" } }), 1);
  assert.equal(await prisma.userPreference.count(), 0);
});

test("a menu saved before the default listed Phone app gets it, and pages an admin removed stay out", { skip }, async () => {
  const added = ["settings.phone-app", "settings.secrets", "settings.name-service"];
  const without = (items: MainMenuEntryConfig[], keys: string[]): MainMenuEntryConfig[] => items
    .filter((item) => !("target" in item && item.target.kind === "DESTINATION" && keys.includes(item.target.destinationKey)))
    .map((item) => (item.children ? { ...item, children: without(item.children, keys) } as MainMenuEntryConfig : item));
  const menu = { items: without(structuredClone(DEFAULT_MAIN_MENU.items), [...added, "settings.context"]) };
  await saveHome(DEFAULT_HOME_MENU, currentSeenKeys());
  await prisma.navConfig.create({ data: { menuKey: "main", version: 5, seenKeys: currentSeenKeys() } });
  for (const data of menuItemRows("main", menu)) await prisma.navMenuItem.create({ data });
  // An admin once added Bot secrets by hand and took it out again.
  const revision = (version: number, items: MainMenuEntryConfig[]) => prisma.navConfigRevision.create({
    data: { menuKey: "main", version, authorId: "alex", snapshot: JSON.parse(JSON.stringify({ main: { items }, customDestinations: [] })) },
  });
  await revision(4, without(DEFAULT_MAIN_MENU.items, ["settings.phone-app", "settings.name-service"]));
  await revision(5, menu.items);
  await prisma.$transaction(change.offerMissingSettingsPages);
  const { main } = await store.loadNavigationPayload("owner");
  assert.deepEqual(main, { items: without(DEFAULT_MAIN_MENU.items, ["settings.context", "settings.secrets"]) });
});

test("TASK-4968: a saved Playground row under Bots moves to Media once, name kept; one put elsewhere stays", { skip }, async () => {
  const row = { id: "main-bots-playground", target: { kind: "DESTINATION" as const, destinationKey: "bots.playground" }, label: "Gifts" };
  const placed = (parent: string): MainMenuEntryConfig[] => structuredClone(DEFAULT_MAIN_MENU.items).map((item) => {
    const children = (item.children ?? []).filter((child) => child.id !== row.id);
    return { ...item, children: item.id === parent ? [...children, row] : children } as MainMenuEntryConfig;
  });
  const { movePlaygroundToMedia } = await import("./mediaMenu");
  for (const [before, after] of [["main-bots", "main-studio"], ["main-chat", "main-chat"], ["none", "none"]] as const) {
    await prisma.navConfig.deleteMany();
    await saveHome(DEFAULT_HOME_MENU, currentSeenKeys());
    await prisma.navConfig.create({ data: { menuKey: "main", version: 5, seenKeys: currentSeenKeys() } });
    for (const data of menuItemRows("main", { items: placed(before) } as typeof DEFAULT_MAIN_MENU)) await prisma.navMenuItem.create({ data });
    await prisma.$transaction(movePlaygroundToMedia);
    const rows = await prisma.navMenuItem.findMany({ where: { menuKey: "main", destinationKey: "bots.playground" } });
    assert.deepEqual(rows.map(({ parentId, label }) => [parentId, label]), after === "none" ? [] : [[after, "Gifts"]], before);
  }
});
