import { DEFAULT_MAIN_MENU } from "./main";
import { destinationKeyOf, isMainMenuGroup } from "./types";
import type { ResolvedMainMenuGroup, ResolvedMainMenuItem } from "./types";

export type NavPageGroup = { id: string; label: string; pages: ResolvedMainMenuItem[] };

/**
 * Headings a section's dropdown draws over its default page list (TASK-4611),
 * by the section's destination. Display only: menus are saved as a flat list
 * and page tabs, addresses and favorites don't use these. Every default page
 * of a section listed here must be in one group.
 */
export const SECTION_PAGE_GROUPS: Readonly<Record<string, ReadonlyArray<{ id: string; label: string; pages: readonly string[] }>>> = {
  settings: [
    { id: "personal", label: "Personal", pages: ["settings.profile", "settings.guidance"] },
    { id: "bots", label: "Bot setup", pages: ["settings.models", "settings.context", "settings.secrets"] },
    { id: "system", label: "System", pages: ["users", "settings.phone-app", "settings.updates", "settings.name-service"] },
    { id: "look", label: "Look & layout", pages: ["settings.appearance", "settings.navigation"] },
    { id: "voice", label: "Voice & avatar", pages: ["voice.voices", "voice.mixer", "avatar.animations"] },
    { id: "connections", label: "Connections", pages: ["settings.integrations", "settings.search", "settings.mcp-servers", "settings.computer-access", "settings.host-access", "settings.helper-pcs"] },
  ],
};

/** A section's default pages, in their default order. */
function defaultPageOrder(sectionKey: string): string[] {
  const section = DEFAULT_MAIN_MENU.items.find((entry) => destinationKeyOf(entry) === sectionKey);
  if (!section || isMainMenuGroup(section)) return [];
  return (section.children ?? []).flatMap((child) => destinationKeyOf(child) ?? []);
}

/**
 * The section's visible pages under their headings, or null to show the plain
 * list. A list someone rearranged, or added a link or group to, stays as they
 * made it. Renamed pages keep their name; hidden, removed and unavailable ones
 * are absent, and so is a heading left with no pages.
 */
export function pageGroupsFor(section: ResolvedMainMenuItem): NavPageGroup[] | null {
  const definitions = section.destinationKey ? SECTION_PAGE_GROUPS[section.destinationKey] : undefined;
  if (!definitions) return null;
  const order = defaultPageOrder(section.destinationKey!);
  const pages = new Map<string, ResolvedMainMenuItem>();
  let last = -1;
  for (const page of section.children) {
    const key = page.kind === "LINK" ? page.destinationKey : null;
    const position = key ? order.indexOf(key) : -1;
    // Also false for a page that isn't a default one (-1) or is listed twice.
    if (page.kind !== "LINK" || !key || position <= last) return null;
    last = position;
    pages.set(key, page);
  }
  const groups = definitions
    .map(({ id, label, pages: keys }) => ({ id, label, pages: keys.flatMap((key) => pages.get(key) ?? []) }))
    .filter((group) => group.pages.length > 0);
  // A page no group names would vanish; one heading alone says nothing.
  const placed = groups.reduce((count, group) => count + group.pages.length, 0);
  return groups.length > 1 && placed === pages.size ? groups : null;
}

/** The same groups as menu entries, one drop-down each, for the section's own row (TASK-4960). */
export function pageGroupEntriesFor(section: ResolvedMainMenuItem): ResolvedMainMenuGroup[] | null {
  return pageGroupsFor(section)?.map(({ id, label, pages }) => ({
    kind: "GROUP", id: `${section.id}-${id}`, label, description: "", icon: section.icon, tone: section.tone, children: pages,
  })) ?? null;
}
