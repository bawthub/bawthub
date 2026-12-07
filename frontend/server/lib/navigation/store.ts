import { prisma } from "../../lib/prisma";
import { NAVIGATION_CATALOG } from "@/lib/navigation/catalog";
import {
  DEFAULT_NAV_FAVORITE_TARGETS,
  NAV_FAVORITES_SETTING_KEY,
  parseNavigationFavoriteTargets,
} from "@/lib/navigation/favorites";
import { DEFAULT_HOME_MENU } from "@/lib/navigation/home";
import { DEFAULT_MAIN_MENU } from "@/lib/navigation/main";
import { DEFAULT_TOOLS_MENU } from "@/lib/navigation/tools";
import { LAUNCHER_STYLES } from "@/lib/navigation/styles";
import { currentSeenKeys, parseSeenKeys, withUnseenDefaults } from "@/lib/navigation/unseenDefaults";
import { migrateSavedMenu, migrateSeenKeys, restorableSnapshot } from "@/lib/navigation/retireTools";
import { validateMenuSave } from "@/lib/navigation/validation";
import {
  deserializeHome,
  deserializeMain,
  deserializeTools,
  menuItemRows,
  targetColumns,
  targetFromColumns,
  toJsonValue,
  trimmedOrNull,
} from "./menuRows";
import type { MenuItemRow } from "./menuRows";
import { NAVIGATION_MENU_KEYS } from "@/lib/navigation/types";
import type {
  NavCustomDestination,
  NavigationFavorite,
  NavigationMenuConfig,
  NavigationMenuConfigs,
  NavigationMenuKey,
  NavigationMenuSaveRequest,
  NavigationPayload,
  NavigationShortcut,
  ShortcutTarget,
} from "@/lib/navigation/types";
import { parseShortcutTarget } from "@/lib/navigation/shortcuts";

export class NavigationVersionConflictError extends Error {
  constructor() {
    super("Navigation changed elsewhere");
    this.name = "NavigationVersionConflictError";
  }
}

export class NavigationPermissionError extends Error {
  constructor() {
    super("Navigation admin access is required");
    this.name = "NavigationPermissionError";
  }
}

export class NavigationRevisionNotFoundError extends Error {
  constructor() {
    super("Navigation revision was not found");
    this.name = "NavigationRevisionNotFoundError";
  }
}

export async function loadNavigationPayload(entityId: string): Promise<NavigationPayload> {
  await seedNavigationIfEmpty();
  const [homeConfig, mainConfig, toolsConfig, customDestinations, admin, favoritePreference, shortcutRows] = await Promise.all([
    loadMenuConfig("home"),
    loadMenuConfig("main"),
    loadMenuConfig("tools"),
    loadCustomDestinations(),
    isNavigationAdmin(entityId),
    prisma.userPreference.findUnique({
      where: { entityId_key: { entityId, key: NAV_FAVORITES_SETTING_KEY } },
    }),
    prisma.navShortcut.findMany({
      where: { entityId: { in: entityId === "_global" ? ["_global"] : ["_global", entityId] } },
      orderBy: [{ entityId: "asc" }, { chord: "asc" }],
    }),
  ]);
  if (!homeConfig || !mainConfig || !toolsConfig) throw new Error("Navigation seed failed");
  return {
    version: homeConfig.version,
    mainVersion: mainConfig.version,
    toolsVersion: toolsConfig.version,
    entityId,
    canAdmin: Boolean(admin),
    catalog: [...NAVIGATION_CATALOG],
    launcherStyles: [...LAUNCHER_STYLES],
    customDestinations,
    favorites: favoritePreference
      ? parseNavigationFavoriteTargets(favoritePreference.value)
      : [...DEFAULT_NAV_FAVORITE_TARGETS],
    shortcuts: mergeNavigationShortcuts(shortcutRows, entityId),
    home: savedMenu("home", deserializeHome(homeConfig.items), homeConfig.seenKeys),
    main: savedMenu("main", deserializeMain(mainConfig.items), mainConfig.seenKeys),
    tools: savedMenu("tools", deserializeTools(toolsConfig.items), toolsConfig.seenKeys),
  };
}

/** A stored menu in the current shape, with unseen defaults merged in (TASK-1347, TASK-2174). */
function savedMenu<K extends NavigationMenuKey>(menuKey: K, stored: NavigationMenuConfigs[K], seenKeys: unknown): NavigationMenuConfigs[K] {
  const legacySeen = parseSeenKeys(seenKeys);
  return withUnseenDefaults(menuKey, migrateSavedMenu(menuKey, stored, legacySeen), DEFAULT_MENUS[menuKey] as NavigationMenuConfigs[K],
    migrateSeenKeys(menuKey, legacySeen));
}

/** Caller must have validated `request` with `validateMenuSave(menuKey, …)`. */
export async function saveNavigationMenu<K extends NavigationMenuKey>(
  rawEntityId: string,
  menuKey: K,
  request: NavigationMenuSaveRequest<K>,
): Promise<NavigationPayload> {
  const entityId = await requireNavigationAdmin(rawEntityId);
  await commitMenu(entityId, menuKey, request.expectedVersion, request[menuKey], request.customDestinations, true);
  return loadNavigationPayload(entityId);
}

export async function saveNavigationFavorites(
  entityId: string,
  favorites: NavigationFavorite[],
): Promise<NavigationPayload> {
  const value = JSON.stringify(parseNavigationFavoriteTargets(favorites));
  await prisma.userPreference.upsert({
    where: { entityId_key: { entityId, key: NAV_FAVORITES_SETTING_KEY } },
    create: { entityId, key: NAV_FAVORITES_SETTING_KEY, value },
    update: { value },
  });
  return loadNavigationPayload(entityId);
}

export async function saveNavigationShortcuts(
  entityId: string,
  shortcuts: NavigationShortcut[],
): Promise<NavigationPayload> {
  await prisma.$transaction(async (tx) => {
    await tx.navShortcut.deleteMany({ where: { entityId } });
    if (shortcuts.length > 0) {
      await tx.navShortcut.createMany({
        data: shortcuts.map((shortcut) => ({
          id: shortcut.id,
          entityId,
          chord: shortcut.chord,
          ...shortcutColumns(shortcut.target),
          enabled: shortcut.enabled,
        })),
      });
    }
  });
  return loadNavigationPayload(entityId);
}

export async function listNavigationRevisions(rawEntityId: string, menuKey: NavigationMenuKey = "home") {
  await requireNavigationAdmin(rawEntityId);
  return prisma.navConfigRevision.findMany({
    where: { menuKey },
    select: { id: true, menuKey: true, version: true, authorId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

export async function restoreNavigationRevision(
  rawEntityId: string,
  menuKey: NavigationMenuKey,
  revisionId: string,
  expectedVersion: number,
): Promise<NavigationPayload> {
  const entityId = await requireNavigationAdmin(rawEntityId);
  const revision = await prisma.navConfigRevision.findFirst({ where: { id: revisionId, menuKey } });
  if (!revision) throw new NavigationRevisionNotFoundError();
  // Snapshots go through the same validator as live saves before they are written back.
  // Snapshots from before TASK-2174 name retired keys; bring them to the current shape first.
  const snapshot = restorableSnapshot(menuKey, revision.snapshot, expectedVersion);
  const validation = validateMenuSave(menuKey, snapshot);
  if (!snapshot || !validation.ok) {
    throw new Error(`Navigation revision snapshot is invalid: ${validation.errors.join("; ")}`);
  }
  const restored = snapshot as unknown as NavigationMenuSaveRequest;
  await commitMenu(entityId, menuKey, expectedVersion, restored[menuKey], restored.customDestinations, true);
  return loadNavigationPayload(entityId);
}

export async function resetNavigationMenu(
  rawEntityId: string,
  menuKey: NavigationMenuKey,
  expectedVersion: number,
): Promise<NavigationPayload> {
  const entityId = await requireNavigationAdmin(rawEntityId);
  // Custom destinations are shared across menus; reset leaves them untouched.
  await commitMenu(entityId, menuKey, expectedVersion, defaultMenu(menuKey), await loadCustomDestinations(), false);
  return loadNavigationPayload(entityId);
}

// ── Menu persistence ────────────────────────────────────────────────────────

type NavigationTransaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

const DEFAULT_MENUS: NavigationMenuConfigs = {
  home: DEFAULT_HOME_MENU,
  main: DEFAULT_MAIN_MENU,
  tools: DEFAULT_TOOLS_MENU,
};

function defaultMenu(menuKey: NavigationMenuKey): NavigationMenuConfig {
  return structuredClone(DEFAULT_MENUS[menuKey]);
}

/** The one write path for a menu: version claim, items, revision snapshot. */
async function commitMenu(
  entityId: string,
  menuKey: NavigationMenuKey,
  expectedVersion: number,
  menu: NavigationMenuConfig,
  customDestinations: NavCustomDestination[],
  writeCustomDestinations: boolean,
) {
  await prisma.$transaction(async (tx) => {
    // The saved menu came from a payload that already showed every catalog
    // destination, so all of them now count as seen (TASK-1347).
    const claimed = await tx.navConfig.updateMany({
      where: { menuKey, version: expectedVersion },
      data: { version: { increment: 1 }, seenKeys: currentSeenKeys() },
    });
    if (claimed.count !== 1) throw new NavigationVersionConflictError();
    if (writeCustomDestinations) await upsertCustomDestinations(tx, customDestinations);
    await tx.navMenuItem.deleteMany({ where: { menuKey } });
    await writeMenuItems(tx, menuKey, menu);
    await tx.navConfigRevision.create({
      data: {
        menuKey,
        version: expectedVersion + 1,
        authorId: entityId,
        // seenKeys lets a restore know which one-time migrations this menu already had.
        snapshot: toJsonValue({ [menuKey]: menu, customDestinations, seenKeys: currentSeenKeys() }),
      },
    });
  });
}

/**
 * Navigation admins are data: rows in NavigationAdmin. A deployment can seed
 * them with NAVIGATION_ADMIN_ENTITY_IDS (comma-separated user entity ids);
 * existing rows are never removed.
 */
export function seedNavigationAdminIds(raw = process.env.NAVIGATION_ADMIN_ENTITY_IDS): string[] {
  return [...new Set((raw ?? "").split(",").map((id) => id.trim()).filter(Boolean))];
}

let navigationSeed: Promise<void> | undefined;

function seedNavigationIfEmpty(): Promise<void> {
  // Coalesce callers, retain successful initialization, retry failures.
  navigationSeed ??= seedNavigation().catch((error) => {
    navigationSeed = undefined;
    throw error;
  });
  return navigationSeed;
}

async function seedNavigation() {
  for (const entityId of seedNavigationAdminIds()) {
    await prisma.navigationAdmin.upsert({ where: { entityId }, create: { entityId }, update: {} });
  }
  for (const menuKey of NAVIGATION_MENU_KEYS) await seedMenuIfEmpty(menuKey);
}

async function seedMenuIfEmpty(menuKey: NavigationMenuKey) {
  const existing = await prisma.navConfig.findUnique({ where: { menuKey } });
  if (existing) return;
  const menu = defaultMenu(menuKey);
  try {
    await prisma.$transaction(async (tx) => {
      await tx.navConfig.create({
        data: { menuKey, version: 1, seenKeys: currentSeenKeys() },
      });
      await writeMenuItems(tx, menuKey, menu);
      await tx.navConfigRevision.create({
        data: { menuKey, version: 1, authorId: "system", snapshot: toJsonValue({ [menuKey]: menu, customDestinations: [] }) },
      });
    });
  } catch (error) {
    const raced = await prisma.navConfig.findUnique({ where: { menuKey } });
    if (!raced) throw error;
  }
}

async function loadMenuConfig(menuKey: NavigationMenuKey) {
  return prisma.navConfig.findUnique({
    where: { menuKey },
    include: { items: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] } },
  });
}

async function loadCustomDestinations(): Promise<NavCustomDestination[]> {
  const rows = await prisma.navCustomDestination.findMany({ orderBy: [{ label: "asc" }, { id: "asc" }] });
  return rows.map(serializeCustomDestination);
}

/**
 * A NavigationAdmin row, or (TASK-2896) a signed-in account with the admin
 * role, such as the owner a fresh install creates, who otherwise could never
 * edit the menus.
 */
async function isNavigationAdmin(entityId: string): Promise<boolean> {
  const [row, account] = await Promise.all([
    prisma.navigationAdmin.findUnique({ where: { entityId } }),
    prisma.authUser.findUnique({ where: { entityId }, select: { role: true, banned: true } }),
  ]);
  return Boolean(row) || (account?.role === "admin" && !account.banned);
}

async function requireNavigationAdmin(entityId: string): Promise<string> {
  await seedNavigationIfEmpty();
  if (!(await isNavigationAdmin(entityId))) throw new NavigationPermissionError();
  return entityId;
}

async function upsertCustomDestinations(tx: NavigationTransaction, customDestinations: NavCustomDestination[]) {
  for (const custom of customDestinations) {
    const data = serializeCustomWrite(custom);
    await tx.navCustomDestination.upsert({ where: { id: custom.id }, create: data, update: data });
  }
}

// ── Item persistence ────────────────────────────────────────────────────────

async function writeMenuItems(tx: NavigationTransaction, menuKey: NavigationMenuKey, menu: NavigationMenuConfig) {
  for (const data of menuItemRows(menuKey, menu)) await tx.navMenuItem.create({ data });
}

/** An action shortcut (TASK-1694) is `RUN_ACTION` + `actionId`; builds before
 *  it read only `NAVIGATE` rows, so they skip action rows instead of misreading them. */
function shortcutColumns(target: ShortcutTarget) {
  return target.kind === "ACTION"
    ? { action: "RUN_ACTION", actionId: target.actionId, destinationKey: null, customId: null }
    : { action: "NAVIGATE", actionId: null, ...targetColumns(target) };
}

function shortcutTargetFromRow(
  row: { action: string; actionId: string | null } & MenuItemRow,
  allowPath: boolean,
): ShortcutTarget | null {
  if (row.action === "RUN_ACTION") return parseShortcutTarget({ kind: "ACTION", actionId: row.actionId });
  return row.action === "NAVIGATE" ? targetFromColumns(row, allowPath) : null;
}

function mergeNavigationShortcuts(
  rows: Array<{ id: string; entityId: string; chord: string; action: string; actionId: string | null; enabled: boolean } & MenuItemRow>,
  entityId: string,
): NavigationShortcut[] {
  const merged = new Map<string, NavigationShortcut>();
  for (const row of rows) {
    const target = shortcutTargetFromRow(row, row.entityId === entityId && entityId !== "_global");
    if (!target) continue;
    merged.set(row.chord, {
      id: row.id,
      chord: row.chord,
      target,
      enabled: row.enabled,
      source: row.entityId === entityId ? "USER" : "GLOBAL",
    });
  }
  return [...merged.values()].sort((left, right) => left.chord.localeCompare(right.chord));
}

// ── Custom destinations ─────────────────────────────────────────────────────

function serializeCustomDestination(row: Record<string, unknown>): NavCustomDestination {
  return {
    id: String(row.id),
    kind: row.kind === "EXTERNAL" ? "EXTERNAL" : "INTERNAL",
    label: String(row.label),
    description: String(row.description ?? ""),
    path: typeof row.path === "string" ? row.path : null,
    url: typeof row.url === "string" ? row.url : null,
    icon: String(row.icon ?? "lucide:ExternalLink"),
    emoji: String(row.emoji ?? "🔗"),
    tone: String(row.tone ?? "cyan"),
    launcherStyle: String(row.launcherStyle ?? "slate"),
  };
}

function serializeCustomWrite(custom: NavCustomDestination) {
  return {
    id: custom.id,
    kind: custom.kind,
    label: custom.label.trim(),
    description: custom.description.trim(),
    path: custom.kind === "INTERNAL" ? trimmedOrNull(custom.path) : null,
    url: custom.kind === "EXTERNAL" ? trimmedOrNull(custom.url) : null,
    icon: custom.icon,
    emoji: custom.emoji,
    tone: custom.tone,
    launcherStyle: custom.launcherStyle,
  };
}
