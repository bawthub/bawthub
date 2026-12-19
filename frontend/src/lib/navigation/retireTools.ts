import { currentDestinationKey, RENAMED_DESTINATION_KEYS } from "./catalog";
import { LAYOUT_GROUP_IDS, TASK_2174_MAIN_MENU } from "./layout2174";
import { AVATAR_TAB, REPOS_PAGES, pickSectionOwner, sectionOfDestination } from "./main";
import { navigationTargetIdentity } from "./targets";
import { isMainMenuGroup, isRecord } from "./types";
import { LAYOUT_MIGRATION_SEEN_KEY, parseSeenKeys } from "./unseenDefaults";
import { CHAT_MODES_MIGRATION_SEEN_KEY, chatModesLayout } from "./chatModes";
import type {
  MainMenuConfig,
  MainMenuEntryConfig,
  MainMenuItemConfig,
  NavigationMenuConfigs,
  NavigationMenuKey,
  NavigationTarget,
} from "./types";

// TASK-2174 retired Tools into Bots, Ops and Settings. Saved navigation is
// migrated at read time, never written back here: the stored rows stay exactly
// as the admin left them until they save again, so the migration is
// idempotent (migrated input passes through unchanged) and reversible (older
// code, or restoring an older revision, still sees the original data).

const LEGACY_TOOLS_ID = "main-tools";

/**
 * Old keys each menu showed by default before TASK-2174. Only these carry
 * their "seen" mark to the renamed key: an admin had the chance to remove
 * them. A launcher-only page that never sat in the menu (Campus, Skills, …)
 * stays unseen, so its new default place is offered once.
 */
const LEGACY_DEFAULT_KEYS: Record<NavigationMenuKey, readonly string[]> = {
  main: [
    "tools", "tools.turn-logs", "tools.chat", "tools.memory", "tools.media", "tools.tts", "tools.bots",
    "tools.approvals", "tools.prompts", "tools.docker", "tools.avatar", "tools.profile", "tools.raw",
    "settings.quotas", "settings.automation", "settings.system",
    // TASK-2168: Tuning was in the main menu by default before it moved to Bots.
    "settings.tuning",
  ],
  home: ["tools", "tools.docker"],
  tools: [
    "tools.schedules", "tools.turn-logs", "tools.chat", "tools.memory", "tools.media", "tools.tts",
    "tools.bots", "tools.bot-tags", "tools.skills", "tools.approvals", "tools.prompts", "tools.docker",
    "tools.avatar", "tools.profile", "tools.raw",
  ],
};

export function renameTarget<T extends { kind: string; destinationKey?: string }>(target: T): T {
  if (target.kind !== "DESTINATION" || !target.destinationKey) return target;
  const key = currentDestinationKey(target.destinationKey);
  return key === target.destinationKey ? target : { ...target, destinationKey: key };
}

/** seenKeys with retired keys renamed, per the rule on LEGACY_DEFAULT_KEYS. */
export function migrateSeenKeys(menuKey: NavigationMenuKey, seenKeys: readonly string[]): string[] {
  const carried = new Set(LEGACY_DEFAULT_KEYS[menuKey]);
  const out = new Set<string>();
  for (const key of seenKeys) {
    if (!(key in RENAMED_DESTINATION_KEYS)) out.add(key);
    else if (carried.has(key)) out.add(RENAMED_DESTINATION_KEYS[key]!);
  }
  return [...out];
}

function renameEntries<E extends { target?: NavigationTarget; children?: readonly unknown[] }>(entries: E[]): E[] {
  return entries.map((entry) => ({
    ...entry,
    ...(entry.target ? { target: renameTarget(entry.target) } : {}),
    ...(entry.children ? { children: renameEntries(entry.children as E[]) } : {}),
  }));
}

function keyOf(entry: MainMenuEntryConfig): string | null {
  return !isMainMenuGroup(entry) && entry.target.kind === "DESTINATION" ? entry.target.destinationKey : null;
}

/** The section a moved Tools entry belongs to: the root of its catalog key; anything else goes to Ops. */
function sectionOf(entry: MainMenuItemConfig): string {
  const root = keyOf(entry)?.split(".")[0];
  return root && ["bots", "ops", "settings", "chat", "voice", "avatar", "studio"].includes(root) ? root : "ops";
}

const SECTION_DEFAULTS = new Map<string, MainMenuItemConfig>(TASK_2174_MAIN_MENU.items
  .filter((entry): entry is MainMenuItemConfig => !isMainMenuGroup(entry))
  .flatMap((entry) => [
    [keyOf(entry)!, entry] as const,
    // Sections folded into a group (Avatar in Voice) still seed their own index link (Viewer).
    ...(entry.children ?? []).filter(isMainMenuGroup).flatMap((group) => {
      const root = keyOf(group.children[0]!)?.split(".")[0];
      const real = TASK_2174_MAIN_MENU.items.some((top) => !isMainMenuGroup(top) && keyOf(top) === root);
      return root && !real ? [[root, { id: group.id, target: { kind: "DESTINATION", destinationKey: root }, children: group.children }] as const] : [];
    }),
  ]));

/**
 * Rebuilds a saved main menu that still has the Tools section. Every Tools
 * child keeps its id, label, icon, tone and hidden flag and moves to the
 * section its destination now lives in, in its saved order; Settings' groups
 * flatten into Settings (a hidden group hides its members). Bots, Ops and
 * Settings go at the end of the top bar and inherit Tools' hidden flag.
 * Returns the menu unchanged when there is no Tools section.
 */
// Without seen keys (restoring a revision snapshot), every old default absent from the menu counts as removed.
export function migrateMainMenu(saved: MainMenuConfig, legacySeenKeys: readonly string[] = LEGACY_DEFAULT_KEYS.main): MainMenuConfig {
  const legacyIndex = saved.items.findIndex((entry) => entry.id === LEGACY_TOOLS_ID);
  if (legacyIndex < 0) return renamedOnly(saved);
  // Default pages the admin had seen and removed stay removed (no index link is re-seeded for them).
  const savedKeys = new Set(allEntries(saved.items as MainMenuEntryConfig[]).map(keyOf));
  const removed = new Set(legacySeenKeys.filter((key) => !savedKeys.has(key)).map(currentDestinationKey));
  const items = renameEntries(saved.items as MainMenuItemConfig[]);
  const tools = items[legacyIndex]!;
  const present = new Set(items.map(keyOf));
  const moved = new Map<string, MainMenuItemConfig[]>();
  let settingsOverrides: MainMenuItemConfig | undefined;
  const place = (entry: MainMenuItemConfig, parentHidden = false) => {
    let section = sectionOf(entry);
    // A page whose section the admin removed from the bar is kept under Ops rather than dropped.
    if (!NEW_SECTIONS.includes(section) && !present.has(section)) section = "ops";
    // Tools' own "Menu" link pointed at the retired hub; Ops' index replaces it.
    if (keyOf(entry) === "ops" && entry.id !== "main-ops") return;
    // A hidden Tools hides the new sections themselves; pages joining an existing section inherit it here.
    const hidden = parentHidden || (tools.hidden && !NEW_SECTIONS.includes(section));
    const placed = clearLegacyActivePath(hidden ? { ...entry, hidden: true } : entry);
    const list = moved.get(section) ?? [];
    // A link to the section's own page (Bots) leads its submenu and is active only on that page.
    if (keyOf(entry) === section) list.unshift({ ...placed, matchExact: true });
    else list.push(placed);
    moved.set(section, list);
  };
  for (const child of tools.children ?? []) {
    if (isMainMenuGroup(child)) {
      child.children.forEach((member) => place(member, child.hidden));
    } else if (child.id === "main-tools-settings") {
      settingsOverrides = child;
      for (const entry of child.children ?? []) {
        // Settings' own hidden flag reaches the members that leave Settings.
        const away = (member: MainMenuItemConfig, hidden?: boolean) =>
          place(member, Boolean(hidden) || (Boolean(child.hidden) && sectionOf(member) !== "settings"));
        if (isMainMenuGroup(entry)) entry.children.forEach((member) => away(member, entry.hidden));
        else away(entry);
      }
    } else place(child);
  }

  const seed = (section: MainMenuItemConfig | undefined, extra?: MainMenuItemConfig[]) =>
    indexLinks(section, extra).filter((link) => !removed.has(keyOf(link)!));
  const sectionItem = (section: string, overrides?: MainMenuItemConfig): MainMenuItemConfig => {
    const base = structuredClone(SECTION_DEFAULTS.get(section)!);
    return {
      ...base,
      ...(overrides ? pickOverrides(overrides) : {}),
      ...(tools.hidden ? { hidden: true } : {}),
      children: [...seed(base, moved.get(section)), ...(moved.get(section) ?? [])],
    };
  };
  const newSections = [sectionItem("bots"), sectionItem("ops"), sectionItem("settings", settingsOverrides)];
  const rest = items.map((entry, index): MainMenuItemConfig | null => {
    if (index === legacyIndex) return null;
    const section = keyOf(entry);
    const extra = section ? moved.get(section) : undefined;
    if (!extra?.length || NEW_SECTIONS.includes(section!)) return entry;
    // A section that gains pages but had no submenu gets its default index link first.
    const children = entry.children?.length ? entry.children : seed(SECTION_DEFAULTS.get(section!), extra);
    return { ...entry, children: [...children, ...extra] };
  });
  // Bots, Ops and Settings close the bar (TASK-2178 order); saved sections keep their order.
  return { ...saved, items: [...rest.filter((entry): entry is MainMenuItemConfig => entry !== null), ...newSections] };
}

const NEW_SECTIONS = ["bots", "ops", "settings"];

function allEntries(entries: MainMenuEntryConfig[]): MainMenuEntryConfig[] {
  return entries.flatMap((entry) => [entry, ...allEntries((entry.children ?? []) as MainMenuEntryConfig[])]);
}

/**
 * The default submenu's link to the section's own page (Conversation, Talk,
 * Viewer, Bots), unless a moved entry already links there.
 */
function indexLinks(section: MainMenuItemConfig | undefined, moved: MainMenuItemConfig[] = []): MainMenuItemConfig[] {
  const own = section && keyOf(section);
  return structuredClone((section?.children ?? []).filter((child): child is MainMenuItemConfig =>
    !isMainMenuGroup(child) && keyOf(child) === own && !moved.some((entry) => entry.id === child.id || keyOf(entry) === own)));
}

function pickOverrides(entry: MainMenuItemConfig): Partial<MainMenuItemConfig> {
  const { label, description, icon, tone, hidden } = entry;
  return Object.fromEntries(Object.entries({ label, description, icon, tone, hidden }).filter(([, value]) => value !== undefined));
}

function clearLegacyActivePath(entry: MainMenuItemConfig): MainMenuItemConfig {
  if (!entry.activePath?.startsWith("/tools")) return entry;
  const rest = { ...entry };
  delete rest.activePath;
  return rest;
}

/**
 * The final TASK-2174 layout for a saved menu. Voice and Avatar leave the top
 * bar; Chat's dropdown becomes Chat, Voice and Avatar groups. Prompts,
 * Context, Memory, Profiles, Skills and Tags become Settings' Context group,
 * Models and Tuning its AI group, leaving Bots with Bots and Campus.
 *
 * Saved entries keep their ids, labels, icons and hidden flags; a hidden
 * Voice or Avatar section hides its pages. A default page the admin removed
 * is not brought back. Pages with nested links are flattened, never dropped.
 * Runs once: a menu that already has any layout group is returned unchanged,
 * so later edits (and the admin's own groups) are left alone.
 */
export function applyFinalLayout(menu: MainMenuConfig): MainMenuConfig {
  const groupIds = new Set<string>(Object.values(LAYOUT_GROUP_IDS));
  if (allEntries(menu.items).some((entry) => groupIds.has(entry.id))) return menu;
  const chatIndex = menu.items.findIndex((entry) => entry.id === "main-chat" && !isMainMenuGroup(entry));
  const settingsIndex = menu.items.findIndex((entry) => entry.id === "main-tools-settings" && !isMainMenuGroup(entry));
  if (chatIndex < 0 && settingsIndex < 0) return menu;

  // Every saved link, flattened out of its section (groups and submenus dissolved).
  const flatten = (entries: MainMenuEntryConfig[] = [], hidden = false): MainMenuItemConfig[] =>
    entries.flatMap((entry) => {
      const isHidden = hidden || Boolean(entry.hidden);
      if (isMainMenuGroup(entry)) return flatten(entry.children, isHidden);
      const { children, ...link } = entry;
      return [isHidden ? { ...link, hidden: true } : link, ...flatten(children, isHidden)];
    });
  const pool = new Map<string, MainMenuItemConfig>();
  const take = (entries: MainMenuItemConfig[]) => entries.forEach((entry) => { if (!pool.has(entry.id)) pool.set(entry.id, entry); });
  const claimed = new Set<string>();
  // Stand-ins this migration creates for a section's own page (never saved rows).
  const standIns = new Set<MainMenuItemConfig>();
  const standIn = (entry: MainMenuItemConfig) => { standIns.add(entry); return entry; };
  const claim = (member: MainMenuItemConfig): MainMenuItemConfig | undefined => {
    const key = keyOf(member);
    const found = pool.get(member.id) ?? [...pool.values()].find((entry) => !claimed.has(entry.id) && key !== null && keyOf(entry) === key);
    if (!found || claimed.has(found.id)) return undefined;
    claimed.add(found.id);
    return found;
  };
  const moved = (sectionId: string) => menu.items.find((entry) => entry.id === sectionId && !isMainMenuGroup(entry)) as MainMenuItemConfig | undefined;

  // Sources: the folded sections (their own link becomes the index page), Chat, Bots and Settings.
  for (const sectionId of ["main-voice", "main-avatar"]) {
    const section = moved(sectionId);
    if (!section || chatIndex < 0) continue;
    const pages = flatten(section.children, Boolean(section.hidden));
    const { children: _children, ...own } = section;
    void _children;
    take(pages.some((page) => keyOf(page) === keyOf(section)) ? pages : [...pages, standIn({ ...own, id: `${sectionId}-index` })]);
  }
  const chat = chatIndex >= 0 ? menu.items[chatIndex] as MainMenuItemConfig : undefined;
  const settings = settingsIndex >= 0 ? menu.items[settingsIndex] as MainMenuItemConfig : undefined;
  const bots = moved("main-bots");
  const chatPages = flatten(chat?.children);
  // A Chat with no submenu still had its own page; Conversation stands for it.
  take(chatPages.some((page) => keyOf(page) === "chat") ? chatPages : [...chatPages, standIn({ id: "main-chat-index", target: { kind: "DESTINATION", destinationKey: "chat" } })]);
  const botPages = flatten(bots?.children, Boolean(bots?.hidden));
  const settingsPages = flatten(settings?.children);
  take(botPages);
  take(settingsPages);

  const defaults = (hostId: string) => (TASK_2174_MAIN_MENU.items.find((entry) => entry.id === hostId) as MainMenuItemConfig).children ?? [];
  const buildGroups = (hostId: string): MainMenuEntryConfig[] => defaults(hostId).filter(isMainMenuGroup).flatMap((group) => {
    const members = group.children.flatMap((member) => {
      const saved = claim(member);
      if (!saved) return [];
      // Index stand-ins take the default member's id and look; real saved links keep
      // theirs, gaining the layout's new name ("Defaults & tuning") only if they had none.
      if (standIns.has(saved)) return [{ ...member, ...(saved.hidden ? { hidden: true } : {}) }];
      // A saved label that repeats its group's name (old Tools › "Chat" for History) reads as a
      // duplicate of the section, so it falls back to the page's own name.
      if (saved.label && saved.label === group.label) {
        const { label: _label, ...rest } = saved;
        void _label;
        return [member.label ? { ...rest, label: member.label } : rest];
      }
      return [!saved.label && member.label ? { ...saved, label: member.label } : saved];
    });
    return members.length ? [{ ...structuredClone(group), children: members }] : [];
  });
  const chatGroups = chat ? buildGroups("main-chat") : [];
  const settingsGroups = settings ? buildGroups("main-tools-settings") : [];
  // Pages that matched no group stay as plain links in their (new) section.
  const leftovers = (pages: MainMenuItemConfig[]) => pages.filter((page) => !claimed.has(page.id) && !standIns.has(page));
  const voiceAvatarLeft = leftovers([...pool.values()].filter((page) => !chatPages.includes(page) && !botPages.includes(page) && !settingsPages.includes(page)));

  const items = menu.items.flatMap((entry, index): MainMenuEntryConfig[] => {
    if (chatIndex >= 0 && (entry.id === "main-voice" || entry.id === "main-avatar")) return [];
    if (index === chatIndex) return [{ ...chat!, children: [...chatGroups, ...leftovers(chatPages), ...voiceAvatarLeft] }];
    if (index === settingsIndex) return [{ ...settings!, children: [...leftovers(settingsPages), ...settingsGroups] }];
    if (bots && entry.id === bots.id) return [{ ...bots, children: leftovers(botPages) }];
    return [entry];
  });
  return { ...menu, items };
}

/**
 * Moves one saved row (by destination) to a new home: a section's own links,
 * or a group inside it, after a given sibling. Idempotent; the row keeps its
 * id, label and hidden flag, and anything nested under it stays where it was.
 * A menu without the row (the admin removed it) or without the destination is
 * left alone.
 */
function moveRow(
  menu: MainMenuConfig,
  key: string,
  to: { section: string; group?: string; after?: string },
): MainMenuConfig {
  const isRow = (entry: MainMenuEntryConfig) => !isMainMenuGroup(entry) && keyOf(entry) === key;
  const host = menu.items.find((entry) => entry.id === to.section && !isMainMenuGroup(entry)) as MainMenuItemConfig | undefined;
  const home = to.group ? host?.children?.find((entry) => entry.id === to.group && isMainMenuGroup(entry)) : host;
  if (!host || !home) return menu;
  if ((home.children ?? []).some(isRow)) return menu;
  let row: MainMenuItemConfig | undefined;
  // `hidden` is inherited: a row leaving a hidden section/group stays hidden, and
  // links promoted out of a hidden row stay hidden too.
  const strip = (entries: MainMenuEntryConfig[], inheritedHidden = false): MainMenuEntryConfig[] => entries.flatMap((entry) => {
    if (!row && isRow(entry)) {
      const { children, ...link } = entry as MainMenuItemConfig;
      row = inheritedHidden ? { ...link, hidden: true } : link;
      const promoted = (children ?? []) as MainMenuEntryConfig[];
      return entry.hidden ? promoted.map((child) => ({ ...child, hidden: true }) as MainMenuEntryConfig) : promoted;
    }
    return entry.children
      ? [{ ...entry, children: strip(entry.children as MainMenuEntryConfig[], inheritedHidden || Boolean(entry.hidden)) } as MainMenuEntryConfig]
      : [entry];
  });
  const items = strip(menu.items) as MainMenuConfig["items"];
  if (!row) return menu;
  const moved = row;
  const insert = (children: MainMenuEntryConfig[]) => {
    const at = to.after ? children.findIndex((entry) => !isMainMenuGroup(entry) && keyOf(entry) === to.after) : -1;
    // Without the anchor, a section's links go before its groups; a group's at its end.
    const fallback = to.group ? children.length : children.filter((entry) => !isMainMenuGroup(entry)).length;
    const next = [...children];
    next.splice(at < 0 ? fallback : at + 1, 0, moved);
    return next;
  };
  return {
    ...menu,
    items: items.map((entry) => {
      if (entry.id !== host.id) return entry;
      const children = (entry.children ?? []) as MainMenuEntryConfig[];
      return {
        ...entry,
        children: to.group
          ? children.map((child) => child.id === to.group && isMainMenuGroup(child) ? { ...child, children: insert(child.children) } : child)
          : insert(children),
      } as MainMenuItemConfig;
    }),
  };
}

/**
 * Later TASK-2174 moves on an already laid-out menu: Turn logs is chat
 * history (Chat › Chat, after History); Tags and Defaults & tuning are per-bot
 * (Bots, after Campus).
 */
export function applyLayoutMoves(menu: MainMenuConfig): MainMenuConfig {
  let next = moveRow(menu, "ops.turn-logs", { section: "main-chat", group: LAYOUT_GROUP_IDS.chat, after: "chat.history" });
  // TASK-2190: a saved Chat › Playground row (renamed to bots.playground) follows it to Bots.
  next = moveRow(next, "bots.playground", { section: "main-bots", after: "bots.campus" });
  next = moveRow(next, "bots.tags", { section: "main-bots", after: "bots.playground" });
  // Saved rows read through migrateSavedMenu are already renamed to bots.tuning
  // (TASK-2168); a menu in the frozen TASK-2174 shape still says settings.tuning.
  for (const key of ["settings.tuning", "bots.tuning"]) next = moveRow(next, key, { section: "main-bots", after: "bots.tags" });
  return next;
}

/**
 * TASK-2168: the section bar is URL-owned, so every saved main menu is read in
 * that shape. Inside each section, groups dissolve into plain links in place
 * (a hidden group hides its members), and a catalog page filed under another
 * section moves to the end of the section that owns its URL
 * (sectionOfDestination), keeping its id, label, icon and hidden flag; one
 * leaving a hidden section stays hidden. A page whose owner is not in the bar
 * stays where it is; one its owner already lists is dropped as a duplicate; a
 * link to the owner's own page leads its list and matches only that page.
 * Top-level entries, top-level groups and custom sections are left alone.
 * Read-time only and idempotent: a menu already in this shape is returned as
 * the same object, so stored rows change only when the admin saves.
 */
export function normalizeSections(menu: MainMenuConfig): MainMenuConfig {
  const sectionOf = (entry: MainMenuEntryConfig) => {
    const key = keyOf(entry);
    return key ? sectionOfDestination(key) : null;
  };
  const tops = menu.items.filter((entry): entry is MainMenuItemConfig => !isMainMenuGroup(entry));
  const owners = new Map<string, string>();
  for (const entry of tops) {
    const section = sectionOf(entry);
    if (!section || owners.has(section)) continue;
    const owner = pickSectionOwner(section, tops, (candidate) => ({
      destinationKey: keyOf(candidate), hidden: Boolean(candidate.hidden), hasChildren: Boolean(candidate.children?.length),
    }));
    if (owner) owners.set(section, owner.id);
  }
  let changed = false;
  const kept = new Map<string, MainMenuEntryConfig[]>();
  const incoming = new Map<string, MainMenuItemConfig[]>();
  for (const entry of menu.items) {
    const here = isMainMenuGroup(entry) ? null : sectionOf(entry);
    if (!here || owners.get(here) !== entry.id || !entry.children?.length) continue;
    const list: MainMenuEntryConfig[] = [];
    const visit = (child: MainMenuEntryConfig, groupHidden: boolean) => {
      if (isMainMenuGroup(child)) {
        changed = true;
        child.children.forEach((member) => visit(member, groupHidden || Boolean(child.hidden)));
        return;
      }
      const owner = sectionOf(child);
      if (owner && owner !== here && owners.has(owner)) {
        changed = true;
        const hidden = groupHidden || Boolean(entry.hidden);
        const target = owners.get(owner)!;
        incoming.set(target, [...(incoming.get(target) ?? []), hidden && !child.hidden ? { ...child, hidden: true } : child]);
        return;
      }
      list.push(groupHidden && !child.hidden ? { ...child, hidden: true } : child);
    };
    entry.children.forEach((child) => visit(child, false));
    kept.set(entry.id, list);
  }
  if (!changed) return menu;
  return {
    ...menu,
    items: menu.items.map((entry) => {
      if (isMainMenuGroup(entry)) return entry;
      const own = kept.get(entry.id);
      const extra = incoming.get(entry.id);
      if (!own && !extra) return entry;
      const children: MainMenuEntryConfig[] = [...(own ?? entry.children ?? [])];
      // Full target identity (key + params + search + hash): links to the same
      // page for different bots or queries are distinct, not duplicates.
      const identityOf = (link: MainMenuEntryConfig) => isMainMenuGroup(link) ? `group:${link.id}` : navigationTargetIdentity(link.target);
      const identities = new Set(children.map(identityOf));
      for (const link of extra ?? []) {
        const identity = identityOf(link);
        if (identities.has(identity)) continue;
        identities.add(identity);
        if (identity === identityOf(entry)) children.unshift({ ...link, matchExact: true });
        else children.push(link);
      }
      return { ...entry, children };
    }),
  };
}

/**
 * TASK-2168: Bone mapping is a view of Avatar, not its own tab. In a section
 * that also links Animations, a Bone mapping link is dropped and the
 * Animations link becomes the Avatar tab: lit on every /avatar view (any old
 * activePath or exact matching is replaced) and labelled Avatar unless the
 * admin named it. A visible Bone mapping link beside a hidden Animations link
 * stays, as does one with no Animations beside it, so a visible entry is
 * never lost. Idempotent; same object when nothing changes.
 */
export function foldAvatarViews(menu: MainMenuConfig): MainMenuConfig {
  let changed = false;
  const items = menu.items.map((entry) => {
    if (isMainMenuGroup(entry) || !entry.children?.length) return entry;
    const animations = entry.children.find((child) => keyOf(child) === "avatar.animations");
    if (!animations || isMainMenuGroup(animations)) return entry;
    const folds = (child: MainMenuEntryConfig) =>
      keyOf(child) === "avatar.bones" && (!animations.hidden || Boolean(child.hidden));
    const hasBones = entry.children.some(folds);
    // An unlabelled link would read "Animations"; the tab is Avatar.
    const needsTab = animations.activePath !== AVATAR_TAB.activePath || Boolean(animations.matchExact) || !animations.label;
    if (!hasBones && !needsTab) return entry;
    changed = true;
    const { matchExact: _matchExact, ...rest } = animations;
    void _matchExact;
    const tab: MainMenuItemConfig = needsTab
      ? { ...rest, activePath: AVATAR_TAB.activePath, label: animations.label || AVATAR_TAB.label }
      : animations;
    return {
      ...entry,
      children: entry.children.flatMap((child) => child === animations ? [tab] : folds(child) ? [] : [child]),
    };
  });
  return changed ? { ...menu, items } : menu;
}

/**
 * TASK-2168: Repos gained two pages, Changes and Files. A saved Repos entry
 * with no dropdown has no list for the unseen-defaults merge to add Files to,
 * so until a menu is saved having seen `repos.files`, a childless Repos owner
 * gets the default pages. Once saved, the admin's arrangement stands.
 */
export function addReposPages(menu: MainMenuConfig, seenKeys: readonly string[] = []): MainMenuConfig {
  if (seenKeys.includes("repos.files")) return menu;
  const tops = menu.items.filter((entry): entry is MainMenuItemConfig => !isMainMenuGroup(entry));
  const owner = pickSectionOwner("repos", tops, (candidate) => ({
    destinationKey: keyOf(candidate), hidden: Boolean(candidate.hidden), hasChildren: Boolean(candidate.children?.length),
  }));
  if (!owner || owner.children?.length) return menu;
  const present = new Set(tops.map(keyOf));
  // A Files link the admin pinned to the top bar stays where it is.
  const pages = REPOS_PAGES.filter((page) => page.target.kind === "DESTINATION"
    && (page.target.destinationKey === "repos" || !present.has(page.target.destinationKey)));
  return {
    ...menu,
    items: menu.items.map((entry) => entry === owner ? { ...owner, children: pages.map((page) => ({ ...page })) } : entry),
  };
}

function renamedOnly(saved: MainMenuConfig): MainMenuConfig {
  return { ...saved, items: renameEntries(saved.items as MainMenuItemConfig[]) };
}

/** A saved menu in the post-TASK-2174 shape. Pure; safe to run on migrated input. */
/**
 * A revision snapshot brought to the current menu shape as a save request.
 * Revisions saved after the one-time layout moves carry seenKeys, so restoring
 * one doesn't re-run those moves over an admin's later arrangement.
 */
export function restorableSnapshot(menuKey: NavigationMenuKey, raw: unknown, expectedVersion: number) {
  if (!isRecord(raw)) return null;
  const { seenKeys, ...stored } = raw;
  const menu = stored[menuKey];
  return {
    ...stored,
    ...(isRecord(menu)
      ? { [menuKey]: migrateSavedMenu(menuKey, menu as unknown as NavigationMenuConfigs[typeof menuKey],
        // Older snapshots have no seenKeys; undefined keeps the legacy-defaults path.
        Array.isArray(seenKeys) ? parseSeenKeys(seenKeys) : undefined) }
      : {}),
    expectedVersion,
  };
}

export function migrateSavedMenu<K extends NavigationMenuKey>(
  menuKey: K, saved: NavigationMenuConfigs[K], legacySeenKeys?: readonly string[],
): NavigationMenuConfigs[K] {
  if (menuKey === "main") {
    const main = migrateMainMenu(saved as MainMenuConfig, legacySeenKeys);
    // The layout moves are one-time: once a menu was saved with them applied,
    // an admin's later moves of those rows must stick.
    const laidOut = legacySeenKeys?.includes(LAYOUT_MIGRATION_SEEN_KEY) ? main : applyLayoutMoves(applyFinalLayout(main));
    const shaped = addReposPages(foldAvatarViews(normalizeSections(laidOut)), legacySeenKeys);
    // TASK-3485 is one-time too: a menu saved after it keeps the admin's arrangement.
    return (legacySeenKeys?.includes(CHAT_MODES_MIGRATION_SEEN_KEY) ? shaped : chatModesLayout(shaped)) as NavigationMenuConfigs[K];
  }
  if (menuKey === "home") {
    const home = saved as NavigationMenuConfigs["home"];
    return { ...home, rows: home.rows.map((row) => ({ ...row, items: renameEntries(row.items) })) } as NavigationMenuConfigs[K];
  }
  const tools = saved as NavigationMenuConfigs["tools"];
  return { ...tools, items: renameEntries(tools.items) } as NavigationMenuConfigs[K];
}
