import type { Prisma } from "@prisma/client";
import { destinationKeyOf, isMainMenuGroup } from "@/lib/navigation/types";
import type { MainMenuConfig, MainMenuEntryConfig } from "@/lib/navigation/types";
import { menuFromRows, menuItemRows } from "../navigation/menuRows";
import { moveRow } from "./menuConversions";
import { writeChangedRows } from "./savedMenus";

/**
 * TASK-4968: Playground moved from the Bots menu to Media (was Studio). A saved
 * menu that still has it under Bots gets the move once, name and look kept; one
 * an admin put anywhere else, or removed, stays as they left it.
 */
export function playgroundUnderMedia(menu: MainMenuConfig): MainMenuConfig {
  const holds = (entries: readonly MainMenuEntryConfig[]): boolean => entries.some((entry) =>
    destinationKeyOf(entry) === "bots.playground" || holds(entry.children ?? []));
  const bots = menu.items.find((entry) => entry.id === "main-bots" && !isMainMenuGroup(entry));
  if (!holds(bots?.children ?? [])) return menu;
  return moveRow(menu, "bots.playground", { section: "main-studio", after: "studio.media" });
}

export async function movePlaygroundToMedia(tx: Prisma.TransactionClient): Promise<void> {
  const main = await tx.navConfig.findUnique({ where: { menuKey: "main" }, include: { items: true } });
  if (!main) return;
  const stored = menuFromRows("main", main.items);
  await writeChangedRows(tx, main.items, menuItemRows("main", stored), menuItemRows("main", playgroundUnderMedia(stored)));
}
