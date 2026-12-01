import { useQuery } from "@tanstack/react-query";
import { parseNavigationFavoriteTargets } from "./favorites";
import { DEFAULT_NAVIGATION_PAYLOAD } from "./home";
import type {
  FavoritesNavigationSaveRequest,
  NavigationMenuKey,
  NavigationMenuSaveRequest,
  NavigationPayload,
  NavigationRevision,
  NavigationRevisionMutationRequest,
  ShortcutsNavigationSaveRequest,
} from "./types";

export const NAVIGATION_QUERY_KEY = ["navigation"] as const;
// v2: catalog aliases became `{ from, to }` objects (TASK-966). Bump on any
// cached-shape change; isUsableCatalog below is the backstop if someone forgets.
const CACHE_KEY = "bawthub-navigation-v2";
const LEGACY_CACHE_KEY = "bawthub-navigation-v1";

export function useNavigationQuery() {
  return useQuery<NavigationPayload>({
    queryKey: NAVIGATION_QUERY_KEY,
    queryFn: fetchNavigation,
    initialData: readNavigationCache() ?? DEFAULT_NAVIGATION_PAYLOAD,
    initialDataUpdatedAt: 0,
    staleTime: 30_000,
    retry: 1,
  });
}

/** Parse a JSON body; an error response with a non-JSON body (a proxy's HTML
 * 502 page) yields {} so the caller reports the status, not a parse error. */
async function readPayload<T>(response: Response): Promise<T> {
  try {
    return await response.json() as T;
  } catch (error) {
    if (response.ok) throw error;
    return {} as T;
  }
}

export async function fetchNavigation(): Promise<NavigationPayload> {
  const response = await fetch("/api/preferences/navigation", { cache: "no-store" });
  if (!response.ok) throw new Error(`Navigation failed (${response.status})`);
  const payload = await response.json() as NavigationPayload;
  writeNavigationCache(payload);
  return payload;
}

export async function saveNavigationMenu<K extends NavigationMenuKey>(
  menuKey: K,
  request: NavigationMenuSaveRequest<K>,
): Promise<NavigationPayload> {
  return navigationMutation("PUT", `/api/preferences/navigation/menus/${menuKey}`, request);
}

export async function saveNavigationFavorites(
  request: FavoritesNavigationSaveRequest,
): Promise<NavigationPayload> {
  return navigationMutation("PUT", "/api/preferences/navigation/favorites", request);
}

export async function saveNavigationShortcuts(
  request: ShortcutsNavigationSaveRequest,
): Promise<NavigationPayload> {
  return navigationMutation("PUT", "/api/preferences/navigation/shortcuts", request);
}

export async function fetchNavigationRevisions(
  menuKey: NavigationMenuKey,
): Promise<NavigationRevision[]> {
  const response = await fetch(
    `/api/preferences/navigation/revisions?menuKey=${encodeURIComponent(menuKey)}`,
    { cache: "no-store" },
  );
  const payload = await readPayload<{ revisions?: NavigationRevision[]; error?: string }>(response);
  if (!response.ok) throw new Error(payload.error || `Revision history failed (${response.status})`);
  return payload.revisions ?? [];
}

export async function restoreNavigationRevision(
  revisionId: string,
  request: NavigationRevisionMutationRequest,
): Promise<NavigationPayload> {
  return navigationMutation(
    "POST",
    `/api/preferences/navigation/revisions/${encodeURIComponent(revisionId)}/restore`,
    request,
  );
}

export async function resetNavigationMenu(
  request: NavigationRevisionMutationRequest,
): Promise<NavigationPayload> {
  return navigationMutation("POST", "/api/preferences/navigation/reset", request);
}

/** The one write path: send, surface server errors as NavigationSaveError, refresh the cache. */
async function navigationMutation(method: "PUT" | "POST", url: string, body: unknown): Promise<NavigationPayload> {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await readPayload<NavigationPayload & {
    error?: string;
    details?: string[];
    current?: NavigationPayload;
  }>(response);
  if (!response.ok) {
    const error = new Error(
      payload.details?.join(" · ") || payload.error || `Navigation update failed (${response.status})`,
    ) as NavigationSaveError;
    error.status = response.status;
    error.details = payload.details;
    error.current = payload.current;
    throw error;
  }
  writeNavigationCache(payload);
  return payload;
}

export interface NavigationSaveError extends Error {
  status?: number;
  details?: string[];
  current?: NavigationPayload;
}

/**
 * A cached payload is only trusted if its catalog matches the shape this
 * bundle reads. It seeds the FIRST render (before the network fetch), so a
 * stale shape crashes the shell before the fetch can heal it — the v1 cache
 * from before TASK-966 stored `aliases` as strings, and `alias.from` blew up
 * AppMainNav on every load until the browser storage was wiped.
 */
function isUsableCatalog(catalog: unknown): boolean {
  return Array.isArray(catalog) && catalog.every((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const { key, path, aliases, chrome } = entry as Record<string, unknown>;
    if (typeof key !== "string" || typeof path !== "string" || !chrome || typeof chrome !== "object") return false;
    return aliases === undefined || (Array.isArray(aliases) && aliases.every(
      (alias) => !!alias && typeof alias === "object" && typeof (alias as { from?: unknown }).from === "string",
    ));
  });
}

export function readNavigationCache(): NavigationPayload | null {
  if (typeof window === "undefined") return null;
  try {
    window.localStorage.removeItem(LEGACY_CACHE_KEY);
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as Partial<NavigationPayload>;
    if (cached.catalog !== undefined && !isUsableCatalog(cached.catalog)) {
      window.localStorage.removeItem(CACHE_KEY);
      return null;
    }
    // The cache seeds the first render before the server can correct it. Re-parse
    // favorites rather than trusting an old or malformed target to reach the nav.
    return {
      ...DEFAULT_NAVIGATION_PAYLOAD,
      ...cached,
      favorites: cached.favorites === undefined
        ? DEFAULT_NAVIGATION_PAYLOAD.favorites
        : parseNavigationFavoriteTargets(cached.favorites),
    };
  } catch {
    return null;
  }
}

function writeNavigationCache(payload: NavigationPayload) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Storage can be unavailable in privacy mode; the in-memory query remains valid.
  }
}
