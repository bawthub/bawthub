import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { boundUser } from "../lib/identity/requestUser";
import { listInitiatives } from "../lib/initiativeInspector";

// TASK-895: public, read-only initiative inspector. Writes stay on the
// internal lease/checkpoint routes; the UI reuses the existing turn stop.
export function createInitiativeInspectorRoutes(deps = { listInitiatives }) {
  const routes = new Hono<AppEnv>();
  routes.get("/api/tasks/initiatives", async (c) => {
    const user = boundUser(c, ...c.req.queries("userId") ?? []);
    if (user instanceof Response) return user;
    c.header("Cache-Control", "no-store");
    try {
      return c.json({ initiatives: await deps.listInitiatives(user) });
    } catch (e) {
      console.error("Initiative list failed:", e instanceof Error ? e.message : "Unknown error");
      return c.json({ error: "Initiatives temporarily unavailable." }, 503);
    }
  });
  return routes;
}

export const initiativeInspectorRoutes = createInitiativeInspectorRoutes();
