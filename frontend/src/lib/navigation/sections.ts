import { AVATAR_TAB, pickSectionOwner, sectionOfDestination } from "./main";
import { navigationTargetIdentity } from "./targets";
import { destinationKeyOf as keyOf, isMainMenuGroup } from "./types";
import type { MainMenuConfig, MainMenuEntryConfig, MainMenuItemConfig } from "./types";

// The shape every main menu is saved in. The store applies it on save, so a
// read never has to. If a release changes which section owns a page, it also
// needs a one-time change (server/lib/dataChanges) to re-shape saved menus.

/** A main menu as it is stored: pages in the section that owns their URL, one Avatar tab. */
export function sectionedMenu(menu: MainMenuConfig): MainMenuConfig {
  return asAvatarTab(normalizeSections(menu));
}

/**
 * TASK-2168: the section bar is URL-owned, so every main menu is saved in
 * that shape. Inside each section, groups dissolve into plain links in place
 * (a hidden group hides its members), and a catalog page filed under another
 * section moves to the end of the section that owns its URL
 * (sectionOfDestination), keeping its id, label, icon and hidden flag; one
 * leaving a hidden section stays hidden. A page whose owner is not in the bar
 * stays where it is; one its owner already lists is dropped as a duplicate; a
 * link to the owner's own page leads its list and matches only that page.
 * Top-level entries, top-level groups and custom sections are left alone.
 * Idempotent: a menu already in this shape is returned as the same object.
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
 * TASK-2168: in a section, an Animations link is the Avatar tab: lit on every
 * /avatar page (any old activePath or exact matching is replaced) and labelled
 * Avatar unless the admin named it. Idempotent; same object when nothing changes.
 */
export function asAvatarTab(menu: MainMenuConfig): MainMenuConfig {
  let changed = false;
  const items = menu.items.map((entry) => {
    if (isMainMenuGroup(entry) || !entry.children?.length) return entry;
    const animations = entry.children.find((child) => keyOf(child) === "avatar.animations");
    if (!animations || isMainMenuGroup(animations)) return entry;
    if (animations.activePath === AVATAR_TAB.activePath && !animations.matchExact && animations.label) return entry;
    changed = true;
    const { matchExact: _matchExact, ...rest } = animations;
    void _matchExact;
    const tab: MainMenuItemConfig = { ...rest, activePath: AVATAR_TAB.activePath, label: animations.label || AVATAR_TAB.label };
    return { ...entry, children: entry.children.map((child) => child === animations ? tab : child) };
  });
  return changed ? { ...menu, items } : menu;
}
