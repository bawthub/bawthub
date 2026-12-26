// TASK-3984: a one-time change runs once per install, and saved menus are
// converted by one. Real migrations; set TENANT_PG_TEST_URL to a THROWAWAY
// cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_MAIN_MENU } from "@/lib/navigation/main";
import type { MainMenuItemConfig } from "@/lib/navigation/types";
import { menuFromRows, menuItemRows, toJsonValue } from "../navigation/menuRows";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";
import { TASK_2174_MAIN_MENU } from "./layout2174";

let db: PgTestDatabase | undefined;
let prisma: typeof import("../prisma")["prisma"];
let applyOnce: typeof import("./applyOnce")["applyOnce"];
let menus: typeof import("./savedMenus");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t3984");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
  ({ applyOnce } = await import("./applyOnce"));
  menus = await import("./savedMenus");
});
after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  await db?.close();
});
beforeEach(async () => {
  if (skip) return;
  await prisma.navConfig.deleteMany();
  await prisma.dataChange.deleteMany();
});

const names = async () => (await prisma.dataChange.findMany({ orderBy: { name: "asc" } })).map((row) => row.name);

test("a change is recorded with its writes, and a recorded one never runs again", { skip }, async () => {
  let runs = 0;
  await Promise.all([1, 2].map(() => applyOnce("t-once", async () => { runs++; })));
  assert.equal(runs, 1);
  assert.deepEqual(await names(), ["t-once"]);
  // Another process has recorded this one.
  await prisma.dataChange.create({ data: { name: "t-elsewhere" } });
  await applyOnce("t-elsewhere", async () => { throw new Error("must not run"); });
});

test("a failed change writes nothing and runs again; an unfinished one keeps its writes", { skip }, async () => {
  await assert.rejects(applyOnce("t-fail", async (tx) => {
    await tx.dataChange.create({ data: { name: "t-partial" } });
    throw new Error("boom");
  }), /boom/);
  assert.deepEqual(await names(), []);
  await applyOnce("t-fail", async () => {});
  await applyOnce("t-later", async (tx) => { await tx.dataChange.create({ data: { name: "t-half" } }); return false; });
  assert.deepEqual(await names(), ["t-fail", "t-half"]);
  await applyOnce("t-later", async () => {});
  assert.deepEqual(await names(), ["t-fail", "t-half", "t-later"]);
});

test("an old saved menu and its revision are converted, and converting again changes nothing", { skip }, async () => {
  const old = structuredClone(TASK_2174_MAIN_MENU);
  (old.items[0] as MainMenuItemConfig).label = "My home";
  await prisma.navConfig.create({ data: { menuKey: "main", version: 3, seenKeys: ["home", "settings.tuning"] } });
  await prisma.navMenuItem.createMany({ data: menuItemRows("main", old) });
  await prisma.navConfigRevision.create({ data: { menuKey: "main", version: 3, authorId: "alex", snapshot: toJsonValue({ main: old, customDestinations: [] }) } });

  await menus.savedMenusConverted();
  const read = async () => {
    const config = await prisma.navConfig.findUniqueOrThrow({ where: { menuKey: "main" }, include: { items: true, revisions: true } });
    return { version: config.version, seenKeys: config.seenKeys, menu: menuFromRows("main", config.items), snapshot: config.revisions[0]!.snapshot };
  };
  const once = await read();
  assert.equal(once.version, 3, "an open menu editor can still save");
  assert.deepEqual(once.seenKeys, ["home", "bots.tuning"]);
  assert.equal((once.menu.items[0] as MainMenuItemConfig).label, "My home");
  assert.ok(!JSON.stringify(once).match(/settings\.tuning|"GROUP"/));
  assert.deepEqual(await prisma.navMenuItem.count({ where: { destinationKey: "settings.tuning" } }), 0);
  assert.deepEqual((once.snapshot as { main: unknown }).main, JSON.parse(JSON.stringify(menus.convertedSnapshot("main", { main: old })!.main)));

  await prisma.$transaction(menus.convertSavedMenus);
  assert.deepEqual(await read(), once);
});

test("a menu already in the current shape keeps its rows", { skip }, async () => {
  await prisma.navConfig.create({ data: { menuKey: "main", seenKeys: ["migration:task-2174-layout", "migration:task-3485-chat-modes", "repos.files"] } });
  await prisma.navMenuItem.createMany({ data: menuItemRows("main", DEFAULT_MAIN_MENU) });
  // A page this release doesn't know stays stored.
  await prisma.navMenuItem.create({ data: { id: "unknown", menuKey: "main", kind: "DESTINATION", destinationKey: "no.such.page", sortOrder: 99 } });
  await prisma.$transaction(menus.convertSavedMenus);
  assert.equal(await prisma.navMenuItem.count({ where: { id: "unknown" } }), 1);
});

test("converting a menu leaves the rows this release can't read, even inside a group it removes", { skip }, async () => {
  const old = structuredClone(TASK_2174_MAIN_MENU);
  await prisma.navConfig.create({ data: { menuKey: "main", seenKeys: ["home"] } });
  await prisma.navMenuItem.createMany({ data: menuItemRows("main", old) });
  const parents = await prisma.navMenuItem.findMany({ where: { menuKey: "main", OR: [{ parentId: null }, { kind: "GROUP" }] } });
  await prisma.navMenuItem.createMany({ data: [null, ...parents.map((row) => row.id)].map((parentId, i) => ({
    id: `unknown-${i}`, menuKey: "main", parentId, kind: "DESTINATION", destinationKey: "no.such.page", label: `Mine ${i}`, sortOrder: 99,
  })) });
  const read = async () => menuFromRows("main", await prisma.navMenuItem.findMany({ where: { menuKey: "main" } }));
  const before = await read();
  const { migrateSavedMenu } = await import("./menuConversions");

  await prisma.$transaction(menus.convertSavedMenus);
  const converted = await read();
  assert.notDeepEqual(converted, before);
  assert.deepEqual(converted, menuFromRows("main", menuItemRows("main", migrateSavedMenu("main", before, ["home"])) as never));
  assert.ok(await prisma.navMenuItem.count({ where: { id: { in: parents.map((row) => row.id) } } }) < parents.length, "a group was removed");
  const unknown = await prisma.navMenuItem.findMany({ where: { destinationKey: "no.such.page" } });
  assert.equal(unknown.length, parents.length + 1);
  assert.ok(unknown.every((row) => row.label === `Mine ${row.id.slice("unknown-".length)}`));
});
