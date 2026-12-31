import { Compass } from "lucide-react";
import { APP_ACTIONS, actionIconRef, type AppActionId } from "@/lib/appActions";
import type { AppActionDefinition } from "@/lib/appActionTypes";
import { runAppAction } from "@/app/appActions/appActionStore";
import { activeChat } from "@/app/appActions/chatPanes";
import { normalizeSiteHref, resolveNavigationTarget, targetFromHref } from "@/lib/navigation/targets";
import { isMainMenuGroup } from "@/lib/navigation/types";
import type { MainMenuEntryConfig, NavigationPayload, NavigationSectionDefinition, NavigationTarget } from "@/lib/navigation/types";
import type { SearchProvider, SearchResult } from "../SearchProvider";

export interface LocationEntry extends SearchResult {
  terms: string[];
  favorite: boolean;
}

const normalize = (text: string) => text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** The live navigation payload is the only index. Hidden menu placements are
 * skipped; hiding a tile is not access control and does not hide its catalog page. */
export function buildLocationIndex(payload: NavigationPayload): LocationEntry[] {
  const entries = new Map<string, LocationEntry>();
  function add(target: NavigationTarget, label?: string, description?: string, favorite = false, terms: string[] = [], section?: NavigationSectionDefinition) {
    // Canonicalize legacy paths so a menu alias and catalog entry aren't duplicates.
    const canonical = target.kind === "PATH" ? targetFromHref(target.path) : target;
    if (!canonical) return;
    const resolved = resolveNavigationTarget(canonical, payload);
    if (!resolved) return; // Parameterized templates without concrete params are not links.
    let href = resolved.href;
    if (resolved.external) {
      try {
        const url = new URL(href);
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
        href = url.href;
      } catch { return; }
    } else {
      const safe = normalizeSiteHref(href);
      if (!safe) return;
      const page = targetFromHref(safe);
      const pageHref = page && resolveNavigationTarget(page, payload)?.href;
      if (!pageHref) return; // A link to a page this install lacks.
      href = pageHref;
    }
    const definition = payload.catalog.find((item) => item.key === resolved.destinationKey);
    const searchTerms = [label ?? resolved.label, resolved.label, description ?? resolved.description, href,
      definition?.title ?? "", ...(section?.keywords ?? definition?.keywords ?? []), ...(section ? [] : definition?.aliases?.map((alias) => alias.from) ?? []), ...terms];
    const existing = entries.get(href);
    if (existing) {
      existing.terms.push(...searchTerms);
      existing.favorite ||= favorite;
      return;
    }
    entries.set(href, {
      id: href, href, title: label || resolved.label, subtitle: description || resolved.description,
      location: { external: resolved.external, icon: section?.icon ?? resolved.icon },
      favorite, terms: searchTerms,
    });
  }
  payload.favorites.forEach((item) => add(item.target, item.label, undefined, true));
  function walk(items: MainMenuEntryConfig[], parents: string[] = []) {
    items.forEach((item) => {
      if (item.hidden) return;
      // A group is not a location; its label is a search term for its members.
      if (isMainMenuGroup(item)) return walk(item.children, [...parents, item.label]);
      add(item.target, item.label, item.description, false, parents);
      walk(item.children ?? [], [...parents, item.label ?? resolveNavigationTarget(item.target, payload)?.label ?? ""]);
    });
  }
  walk(payload.main.items);
  payload.home.rows.forEach((row) => row.items.forEach((item) => {
    if (!item.hidden) add(item.target, item.label, item.description, false, [row.label]);
  }));
  payload.customDestinations.forEach((custom) => add({ kind: "CUSTOM", customId: custom.id }));
  payload.catalog.forEach((entry) => {
    add({ kind: "DESTINATION", destinationKey: entry.key });
    entry.sections?.forEach((section) => add(
      { kind: "DESTINATION", destinationKey: entry.key, search: section.search },
      section.label, `${entry.label} · ${section.description}`, false, [], section,
    ));
  });
  return [...entries.values()];
}

/**
 * App actions, so they can be reached without a keyboard: those that work on
 * any page, and those for a chat while one is on screen that can do them. The
 * chat is the one being used when Search opened.
 */
function actionEntries(): LocationEntry[] {
  const chat = activeChat();
  return (APP_ACTIONS as readonly AppActionDefinition[])
    .filter((action) => (action.scope === "chat" ? !!chat && !action.unavailable?.(chat) && !action.command?.template : !action.routePrefixes))
    .map((action) => ({
      id: `action:${action.id}`, href: "", title: action.label, subtitle: action.description,
      location: { external: false, icon: actionIconRef(action) }, favorite: false,
      terms: [action.label, action.description, ...(action.keywords ?? [])],
      onSelect: () => { runAppAction(action.id as AppActionId, chat && action.scope === "chat" ? { chat } : undefined); },
    }));
}

export function searchLocations(index: LocationEntry[], query: string, limit: number) {
  const q = normalize(query.trim());
  const tokens = q.split(/\s+/).filter(Boolean);
  const matches = index.flatMap((entry) => {
    const title = normalize(entry.title);
    const haystack = normalize(entry.terms.join(" "));
    if (!tokens.every((token) => haystack.includes(token))) return [];
    const score = !q ? (entry.favorite ? 10 : 0)
      : (title === q ? 100 : title.startsWith(q) ? 80 : title.includes(q) ? 60 : 20)
        + (entry.favorite ? 2 : 0);
    return [{ ...entry, score }];
  }).sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  return { results: matches.slice(0, limit), totalCount: matches.length };
}

export function createLocationsProvider(payload: NavigationPayload): SearchProvider {
  const pages = buildLocationIndex(payload);
  // First, so an action leads a page with the same name. Suggestions before typing stay pages.
  return {
    id: "locations", label: "Locations", icon: Compass,
    search: async (query, opts) => {
      opts.signal.throwIfAborted();
      return searchLocations(query.trim() ? [...actionEntries(), ...pages] : pages, query, opts.limit);
    },
  };
}
