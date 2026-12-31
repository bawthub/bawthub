import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { NAV_FAVORITES_SETTING_KEY } from "@/lib/navigation/favorites";
import type { HomeMenuConfig, NavigationFavorite } from "@/lib/navigation/types";
import { currentSeenKeys, parseSeenKeys, withUnseenDefaults } from "@/lib/navigation/unseenDefaults";
import { menuFromRows, menuItemRows } from "../navigation/menuRows";
import { applyOnce } from "./applyOnce";
import { movePlaygroundToMedia } from "./mediaMenu";
import { savedMenusConverted, writeChangedRows } from "./savedMenus";

const page = (id: string, destinationKey: string) => ({ id, target: { kind: "DESTINATION" as const, destinationKey } });

/** The Home every install started with before TASK-4027. */
export const EARLIER_HOME: HomeMenuConfig = {
  rows: [{
    id: "home-primary", label: "Main menu", columns: 4,
    items: [
      page("home-tasks", "tasks"),
      page("tile-f9ee12d7-6d5f-405e-93d9-d6f5cc63f727", "bots.campus"),
      page("tile-f9e6a2b1-1f2c-482e-a435-2a1634c10c10", "avatar"),
    ],
  }],
};

/** The pins shown until TASK-4027 to anyone who had never saved their own. */
export const EARLIER_PINS: NavigationFavorite[] = [
  page("favorite-d0801236-5103-434e-8c79-0441f7e45076", "settings.models"),
  page("favorite-86d9694f-8ae2-48cd-a50d-9655072d1ec9", "bots.playground"),
];

/**
 * The starting Home and pins changed in TASK-4027. An install that is already
 * in use keeps what it shows; await this before reading or seeding a menu.
 */
export async function startingMenuKept(): Promise<void> {
  await savedMenusConverted();
  await applyOnce("starting-menu-kept", keepStartingMenu);
  await applyOnce("missing-settings-pages-offered", offerMissingSettingsPages);
  await applyOnce("playground-under-media", movePlaygroundToMedia);
}

/** Settings pages the default main menu left out until TASK-4376. */
const MISSING_SETTINGS_PAGES: readonly string[] = ["settings.phone-app", "settings.secrets", "settings.name-service"];

/**
 * Menus were saved with every page counted as seen, these included, though the
 * default never listed them. Count them as unseen, so the default adds them.
 * Every save keeps a revision: a page in any of them was an admin's own, so if
 * it is gone now, they removed it and it stays out.
 */
export async function offerMissingSettingsPages(tx: Prisma.TransactionClient): Promise<void> {
  const main = await tx.navConfig.findUnique({ where: { menuKey: "main" }, include: { revisions: { select: { snapshot: true } } } });
  if (!main) return;
  const everSaved = JSON.stringify(main.revisions);
  const offered = MISSING_SETTINGS_PAGES.filter((key) => !everSaved.includes(JSON.stringify(key)));
  await tx.navConfig.update({
    where: { menuKey: "main" },
    data: { seenKeys: parseSeenKeys(main.seenKeys).filter((key) => !offered.includes(key)) },
  });
}

export async function keepStartingMenu(tx: Prisma.TransactionClient): Promise<void> {
  const home = await tx.navConfig.findUnique({ where: { menuKey: "home" }, include: { items: true } });
  if (!home) return; // A new install: nothing to keep.

  // Pages the saved Home had not seen were filled in from the default on each
  // read. Store them, and count every page as seen so the new default adds none.
  const seenKeys = parseSeenKeys(home.seenKeys);
  const stored = menuFromRows("home", home.items);
  const before = menuItemRows("home", stored);
  const shown = withUnseenDefaults("home", stored, EARLIER_HOME, seenKeys);
  // A row this release can't read, or one in another menu, may already have a
  // filled-in tile's id. It stays as it is, and the tile gets an id of its own.
  const readable = new Set(before.map((row) => row.id));
  const otherRows = await tx.navMenuItem.findMany({ select: { id: true } });
  const taken = new Set(otherRows.map((row) => row.id).filter((id) => !readable.has(id)));
  const rows = shown.rows.map((row) => ({
    ...row, items: row.items.map((tile) => (taken.has(tile.id) ? { ...tile, id: `tile-${randomUUID()}` } : tile)),
  }));
  await writeChangedRows(tx, home.items, before, menuItemRows("home", { ...shown, rows }));
  await tx.navConfig.update({
    where: { menuKey: "home" },
    data: { seenKeys: [...new Set([...seenKeys, ...currentSeenKeys()])] },
  });

  const [accounts, preferences] = await Promise.all([
    tx.authUser.findMany({ select: { entityId: true } }),
    tx.userPreference.findMany({ distinct: ["entityId"], select: { entityId: true } }),
  ]);
  const users = new Set([...accounts, ...preferences].map((row) => row.entityId));
  users.delete("_global");
  await tx.userPreference.createMany({
    data: [...users].map((entityId) => ({ entityId, key: NAV_FAVORITES_SETTING_KEY, value: JSON.stringify(EARLIER_PINS) })),
    skipDuplicates: true,
  });
}
