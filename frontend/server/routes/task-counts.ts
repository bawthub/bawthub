import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { readTaskCounts } from "../lib/taskCounts";

/** Mounted after the same identity/service/user middleware as task list reads. */
export function createTaskCountRoutes(read = readTaskCounts): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.get("/api/tasks/counts", async (c) => {
    const groups = c.req.queries("group");
    if (groups !== undefined && (groups.length !== 1 || groups[0] !== "agentBotId,status")) {
      return c.json({ error: "group must be agentBotId,status" }, 400);
    }
    c.header("Cache-Control", "no-store");
    return c.json(await read());
  });
  return routes;
}

export const taskCountRoutes = createTaskCountRoutes();
