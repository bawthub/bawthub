import { buildDestinationHref, currentDestinationKey, findNavigationDestination, NAVIGATION_CATALOG } from "./catalog";
import { isNavigationTone, isRecord, NAVIGATION_ID_PATTERN } from "./types";
import type { NavigationDestinationDefinition, NavigationFavorite, NavigationPayload, NavigationTarget, NavigationTone } from "./types";
import { randomUuid } from "@/lib/randomUuid";

export type ResolvedNavigationTarget = {
  destinationKey: string | null;
  href: string;
  external: boolean;
  label: string;
  description: string;
  icon: string;
  emoji: string;
  tone: NavigationTone;
  launcherStyle: string;
};

type TargetPayload = Pick<NavigationPayload, "catalog" | "customDestinations">;

/** Canonical same-origin URL with the path, query and hash intact. */
export function normalizeSiteHref(rawHref: string, origin?: string): string | null {
  const href = rawHref.trim();
  if (!href || href.includes("\\") || href.startsWith("//")) return null;
  if (Array.from(href).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return null;
  if (!href.startsWith("/") && !origin) return null;
  try {
    const base = new URL(origin ?? "https://site.invalid");
    const url = new URL(href, base);
    if (url.origin !== base.origin || !["http:", "https:"].includes(url.protocol)) return null;
    if (!href.startsWith("/") && !/^https?:\/\//i.test(href)) return null;
    if (url.username || url.password || url.pathname.startsWith("//")) return null;
    const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : "/";
    return `${pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

/** The catalog's scored matcher is the sole source of href→target mappings. */
export function targetFromHref(rawHref: string, catalog: ReadonlyArray<NavigationDestinationDefinition> = NAVIGATION_CATALOG, origin?: string): NavigationTarget | null {
  const href = normalizeSiteHref(rawHref, origin);
  if (!href) return null;
  const url = new URL(href, "https://site.invalid");
  const match = findNavigationDestination(url.pathname, catalog, true);
  if (!match) return { kind: "PATH", path: href };
  const alias = match.aliasTo ? new URL(match.aliasTo, "https://site.invalid") : null;
  // Same rule as legacyRedirectTarget: the alias's own query, with the
  // visitor's query merged on top (theirs wins on a clash). Repeated visitor
  // keys (e.g. several `turn` values) are all kept; canonical routes keep the
  // visitor's query verbatim.
  let search = url.search;
  if (alias?.search) {
    const query = new URLSearchParams(alias.search);
    for (const name of new Set(url.searchParams.keys())) query.delete(name);
    for (const [name, value] of url.searchParams) query.append(name, value);
    search = `?${query}`;
  }
  return {
    kind: "DESTINATION", destinationKey: match.key,
    ...(Object.keys(match.matchedParams).length ? { params: match.matchedParams } : {}),
    ...(search ? { search } : {}),
    ...((url.hash || alias?.hash) ? { hash: url.hash || alias?.hash } : {}),
  };
}

/** Legacy saved launcher rows still target `tasks` (/tasks = Relay). Only the
 * two top-level Tasks launchers now open the Board; Relay children, favorites,
 * shortcuts and user-retargeted launcher rows keep their own destinations. */
export function resolveTasksLauncherTarget(id: string, target: NavigationTarget, payload: TargetPayload): ResolvedNavigationTarget | null {
  // Saved Relay rows predate /tasks/relay and still target `tasks` (TASK-3399).
  if (target.kind === "DESTINATION" && target.destinationKey === "tasks" && /-tasks-relay$/.test(id)) {
    return resolveNavigationTarget({ ...target, destinationKey: "tasks.relay" }, payload);
  }
  const resolved = resolveNavigationTarget(target, payload);
  if (!resolved || (id !== "main-tasks" && id !== "home-tasks") ||
      target.kind !== "DESTINATION" || target.destinationKey !== "tasks" ||
      target.params || target.search || target.hash) return resolved;
  const board = resolveNavigationTarget({ kind: "DESTINATION", destinationKey: "tasks.board" }, payload);
  return board ? { ...resolved, href: board.href } : resolved;
}

export function resolveNavigationTarget(target: NavigationTarget, payload: TargetPayload): ResolvedNavigationTarget | null {
  if (target.kind === "DESTINATION") {
    // Retired (pre-TASK-2174) keys still resolve to their new pages.
    const key = currentDestinationKey(target.destinationKey);
    const destination = payload.catalog.find((entry) => entry.key === key);
    if (!destination) return null;
    const href = buildDestinationHref(destination, target.params);
    if (!href) return null;
    const bot = target.params?.bot?.trim();
    return {
      destinationKey: destination.key, href: `${href}${target.search ?? ""}${target.hash ?? ""}`, external: false,
      label: bot ? destination.label.replace(/\s·\sBot$/, "") + ` · ${bot}` : destination.label,
      description: destination.description, icon: destination.icon, emoji: destination.emoji,
      tone: destination.tone, launcherStyle: destination.launcherStyle,
    };
  }
  if (target.kind === "PATH") {
    const href = normalizeSiteHref(target.path);
    if (!href) return null;
    const pathname = new URL(href, "https://site.invalid").pathname;
    const tail = pathname.split("/").filter(Boolean).at(-1) || "Home";
    return { destinationKey: null, href, external: false,
      label: tail.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase()),
      description: "Site link", icon: "lucide:Link", emoji: "🔗", tone: "slate", launcherStyle: "slate" };
  }
  const custom = payload.customDestinations.find((entry) => entry.id === target.customId);
  if (!custom) return null;
  const href = custom.kind === "EXTERNAL" ? custom.url : custom.path;
  if (!href) return null;
  return {
    destinationKey: null, href, external: custom.kind === "EXTERNAL", label: custom.label,
    description: custom.description, icon: custom.icon, emoji: custom.emoji,
    tone: isNavigationTone(custom.tone) ? custom.tone : "slate",
    launcherStyle: custom.launcherStyle,
  };
}

/** One strict target parser for admin menus and per-user collections. */
export function parseNavigationTarget(value: unknown, { allowPath = false, catalog = NAVIGATION_CATALOG }: {
  allowPath?: boolean; catalog?: ReadonlyArray<NavigationDestinationDefinition>;
} = {}): NavigationTarget | null {
  if (!isRecord(value)) return null;
  if (value.kind === "PATH") {
    if (!allowPath || typeof value.path !== "string") return null;
    const path = normalizeSiteHref(value.path);
    return path ? { kind: "PATH", path } : null;
  }
  if (value.kind === "CUSTOM") {
    return typeof value.customId === "string" && NAVIGATION_ID_PATTERN.test(value.customId)
      ? { kind: "CUSTOM", customId: value.customId } : null;
  }
  if (value.kind !== "DESTINATION" || typeof value.destinationKey !== "string") return null;
  // A key retired by TASK-2174 (saved favorites, shortcuts, old snapshots) resolves to its new key.
  const destinationKey = currentDestinationKey(value.destinationKey);
  const destination = catalog.find((entry) => entry.key === destinationKey);
  if (!destination) return null;
  if (value.params !== undefined && !isRecord(value.params)) return null;
  const params: Record<string, string> = {};
  for (const [key, raw] of Object.entries(isRecord(value.params) ? value.params : {})) {
    if (!(key in (destination.params ?? {})) || typeof raw !== "string" || !raw.trim()) return null;
    params[key] = raw.trim();
  }
  if (!buildDestinationHref(destination, params)) return null;
  const search = value.search;
  const hash = value.hash;
  if (search !== undefined && (typeof search !== "string" || (search && !search.startsWith("?")))) return null;
  if (hash !== undefined && (typeof hash !== "string" || (hash && !hash.startsWith("#")))) return null;
  return { kind: "DESTINATION", destinationKey: destination.key,
    ...(Object.keys(params).length ? { params } : {}),
    ...(search ? { search } : {}), ...(hash ? { hash } : {}) };
}

export function navigationTargetIdentity(target: NavigationTarget): string {
  if (target.kind === "PATH") return `path:${normalizeSiteHref(target.path) ?? target.path}`;
  if (target.kind === "CUSTOM") return `custom:${target.customId}`;
  return `destination:${target.destinationKey}:${JSON.stringify(Object.entries(target.params ?? {}).sort(([a], [b]) => a.localeCompare(b)))}:${target.search ?? ""}:${target.hash ?? ""}`;
}

export function navigationTargetIdentities(items: Iterable<{ target: NavigationTarget }>): Set<string> {
  return new Set(Array.from(items, (item) => navigationTargetIdentity(item.target)));
}

export function toggleNavigationFavorite(favorites: ReadonlyArray<NavigationFavorite>, target: NavigationTarget, id?: string): NavigationFavorite[] {
  const identity = navigationTargetIdentity(target);
  return favorites.some((item) => navigationTargetIdentity(item.target) === identity)
    ? favorites.filter((item) => navigationTargetIdentity(item.target) !== identity)
    : [...favorites, { id: id ?? `favorite-${randomUuid()}`, target }];
}

export function navigationTargetMatchesHref(target: NavigationTarget, rawHref: string, payload: TargetPayload): boolean {
  const href = normalizeSiteHref(rawHref);
  if (!href) return false;
  const current = targetFromHref(href, payload.catalog);
  if (current && navigationTargetIdentity(current) === navigationTargetIdentity(target)) return true;
  const resolved = resolveNavigationTarget(target, payload);
  if (!resolved || resolved.external) return false;
  const targetUrl = new URL(resolved.href, "https://site.invalid");
  const currentUrl = new URL(href, "https://site.invalid");
  return (currentUrl.pathname === targetUrl.pathname
      || (targetUrl.pathname !== "/" && currentUrl.pathname.startsWith(`${targetUrl.pathname}/`)))
    && (!targetUrl.search || targetUrl.search === currentUrl.search)
    && (!targetUrl.hash || targetUrl.hash === currentUrl.hash);
}
