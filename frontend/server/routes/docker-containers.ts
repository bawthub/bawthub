import type { Context, Hono } from "hono";
import type { AppEnv } from "../lib/env";

/** Transitional tombstones: old browser tabs must never dispatch to Docker. */
export function registerDockerContainerRoutes(app: Hono<AppEnv>): void {
  const retired = (c: Context<AppEnv>) =>
    c.json({ error: "The container API has moved to the ops service catalog." }, 410);

  app.get("/api/docker/containers", retired);
  app.post("/api/docker/containers", retired);
  app.post("/api/docker/containers/:id/:action", retired);
}
