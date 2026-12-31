import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import { guardedUser } from "../lib/identity/requestUser";
import { isAutomationSession } from "../lib/automationSession";
import {
  listNavigationRevisions,
  listPages,
  loadNavigationPayload,
  NavigationPermissionError,
  NavigationRevisionNotFoundError,
  NavigationVersionConflictError,
  resetNavigationMenu,
  restoreNavigationRevision,
  saveNavigationFavorites,
  saveNavigationMenu,
  saveNavigationShortcuts,
} from "../lib/navigation/store";
import { NAVIGATION_CATALOG } from "@/lib/navigation/catalog";
import {
  MAX_NAV_FAVORITES,
  parseNavigationFavoriteTargets,
} from "@/lib/navigation/favorites";
import { isNavigationMenuKey } from "@/lib/navigation/menus";
import { isRecord, type NavigationMenuKey, type NavigationMenuSaveRequest } from "@/lib/navigation/types";
import { validateMenuSave } from "@/lib/navigation/validation";
import { validateNavigationShortcuts } from "@/lib/navigation/shortcuts";

export const navigationRoutes = new Hono<AppEnv>();

// TASK-3314: a bot-driven browser reads the user's navigation but can't save
// over it; his other devices would load the change.
navigationRoutes.use("/api/preferences/navigation/*", async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && isAutomationSession(c)) {
    return c.json({ error: "A bot's browser can't change this user's saved navigation. Use a throwaway user to test navigation edits." }, 403);
  }
  await next();
});

/** Single error mapping for every navigation route. */
async function navigationErrorResponse(c: Context<AppEnv>, error: unknown, route: string, failure: string) {
  if (error instanceof NavigationPermissionError) return c.json({ error: error.message }, 403);
  if (error instanceof NavigationRevisionNotFoundError) return c.json({ error: error.message }, 404);
  if (error instanceof NavigationVersionConflictError) {
    const current = await loadNavigationPayload(guardedUser(c));
    return c.json({ error: error.message, current }, 409);
  }
  console.error(`${route} error:`, error);
  return c.json({ error: failure }, 500);
}

navigationRoutes.get("/api/preferences/navigation", async (c) => {
  try {
    return c.json(await loadNavigationPayload(guardedUser(c)));
  } catch (error) {
    return navigationErrorResponse(c, error, "GET /api/preferences/navigation", "Failed to load navigation");
  }
});

/** For a call that opens a page by name (TASK-4746). */
navigationRoutes.get("/api/preferences/navigation/pages", async (c) => {
  try {
    return c.json({ pages: await listPages() });
  } catch (error) {
    return navigationErrorResponse(c, error, "GET /api/preferences/navigation/pages", "Failed to list pages");
  }
});

navigationRoutes.put("/api/preferences/navigation/menus/:menuKey", async (c) => {
  const menuKey = c.req.param("menuKey");
  if (!isNavigationMenuKey(menuKey)) return c.json({ error: "Invalid navigation menu" }, 400);
  try {
    const body: unknown = await c.req.json();
    const validation = validateMenuSave(menuKey, body);
    if (!validation.ok) return c.json({ error: "Invalid navigation", details: validation.errors }, 400);
    return c.json(await saveNavigationMenu(guardedUser(c), menuKey, body as NavigationMenuSaveRequest));
  } catch (error) {
    return navigationErrorResponse(c, error, `PUT /api/preferences/navigation/menus/${menuKey}`, `Failed to save ${menuKey} navigation`);
  }
});

navigationRoutes.put("/api/preferences/navigation/favorites", async (c) => {
  try {
    const body: unknown = await c.req.json();
    const rawFavorites = isRecord(body) ? body.favorites : undefined;
    if (!Array.isArray(rawFavorites) || rawFavorites.length > MAX_NAV_FAVORITES) {
      return c.json({ error: `Favorites must be an array of at most ${MAX_NAV_FAVORITES} items` }, 400);
    }
    const favorites = parseNavigationFavoriteTargets(rawFavorites);
    if (favorites.length !== rawFavorites.length) {
      return c.json({ error: "Favorites contain an invalid or duplicate target" }, 400);
    }
    return c.json(await saveNavigationFavorites(guardedUser(c), favorites));
  } catch (error) {
    return navigationErrorResponse(c, error, "PUT /api/preferences/navigation/favorites", "Failed to save navigation favorites");
  }
});

navigationRoutes.put("/api/preferences/navigation/shortcuts", async (c) => {
  try {
    const body: unknown = await c.req.json();
    const current = await loadNavigationPayload(guardedUser(c));
    const validation = validateNavigationShortcuts(isRecord(body) ? body.shortcuts : undefined, {
      ...current,
      // A saved shortcut to a page this install lacks stays saved, like a menu entry.
      catalog: [...NAVIGATION_CATALOG],
    });
    if (!validation.ok) {
      return c.json({ error: "Invalid shortcuts", details: validation.errors }, 400);
    }
    return c.json(await saveNavigationShortcuts(
      guardedUser(c),
      validation.shortcuts.map((shortcut) => ({ ...shortcut, source: "USER" as const })),
    ));
  } catch (error) {
    return navigationErrorResponse(c, error, "PUT /api/preferences/navigation/shortcuts", "Failed to save navigation shortcuts");
  }
});

navigationRoutes.get("/api/preferences/navigation/revisions", async (c) => {
  const menuKey = c.req.query("menuKey") ?? "home";
  if (!isNavigationMenuKey(menuKey)) return c.json({ error: "Invalid navigation menu" }, 400);
  try {
    return c.json({ revisions: await listNavigationRevisions(guardedUser(c), menuKey) });
  } catch (error) {
    return navigationErrorResponse(c, error, "GET /api/preferences/navigation/revisions", "Failed to load navigation revisions");
  }
});

navigationRoutes.post("/api/preferences/navigation/revisions/:id/restore", async (c) => {
  try {
    const request = revisionMutationRequest(await c.req.json());
    if (!request) return c.json({ error: "menuKey and expectedVersion are required" }, 400);
    return c.json(await restoreNavigationRevision(guardedUser(c), request.menuKey, c.req.param("id"), request.expectedVersion));
  } catch (error) {
    return navigationErrorResponse(c, error, "POST /api/preferences/navigation/revisions/:id/restore", "Failed to restore navigation revision");
  }
});

navigationRoutes.post("/api/preferences/navigation/reset", async (c) => {
  try {
    const request = revisionMutationRequest(await c.req.json());
    if (!request) return c.json({ error: "menuKey and expectedVersion are required" }, 400);
    return c.json(await resetNavigationMenu(guardedUser(c), request.menuKey, request.expectedVersion));
  } catch (error) {
    return navigationErrorResponse(c, error, "POST /api/preferences/navigation/reset", "Failed to reset navigation");
  }
});

function revisionMutationRequest(body: unknown): { menuKey: NavigationMenuKey; expectedVersion: number } | null {
  if (!isRecord(body) || !isNavigationMenuKey(body.menuKey)) return null;
  const { expectedVersion } = body;
  if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion) || expectedVersion < 0) return null;
  return { menuKey: body.menuKey, expectedVersion };
}
