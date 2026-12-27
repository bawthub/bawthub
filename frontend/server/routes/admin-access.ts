/**
 * Whether this person may do what only an admin can: change models, settings,
 * integrations, hosts and repos (TASK-4300, TASK-4308). Pages hide what they
 * can't use; the route rules still decide.
 *
 * GET /api/admin-access  → {isAdmin}
 */

import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { mayUse } from "../middleware/routeGuard";

export const adminAccessRoutes = new Hono<AppEnv>();

// Asked of one admin route; the test checks the others answer the same.
adminAccessRoutes.get("/api/admin-access", (c) =>
  c.json({ isAdmin: mayUse(c, "POST", "/api/media/models") }, 200, { "Cache-Control": "no-store" }),
);
