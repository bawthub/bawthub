import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { readTaskCounts } from "../lib/taskCounts";
import { readBlockedCount } from "../lib/taskWrites/blockedCount";

/** Mounted after the same identity/service/user middleware as task list reads. */
export function createTaskCountRoutes(read = readTaskCounts, readBlocked = readBlockedCount): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.get("/api/tasks/counts", async (c) => {
    const groups = c.req.queries("group");
    if (groups !== undefined && (groups.length !== 1 || groups[0] !== "agentBotId,status")) {
      return c.json({ error: "group must be agentBotId,status" }, 400);
    }
    c.header("Cache-Control", "no-store");
    return c.json(await read());
  });
  // TASK-3180: the Tasks badge's stamped BLOCKED total (same read and stamp as
  // task_changed), so the client orders HTTP and streamed counts together.
  routes.get("/api/tasks/blocked-count", async (c) => {
    c.header("Cache-Control", "no-store");
    const blocked = await readBlocked();
    return blocked ? c.json(blocked) : c.json({ error: "blocked count unavailable" }, 503);
  });
  return routes;
}

export const taskCountRoutes = createTaskCountRoutes();
