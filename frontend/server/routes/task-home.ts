import type { Hono } from "hono";
import { TASK_HOME_PAGE_SIZE } from "@/lib/taskHome";
import type { AppEnv } from "../lib/env";
import { readTaskHome } from "../lib/taskHomeStore";

export function registerTaskHomeRoutes(routes: Hono<AppEnv>, read = readTaskHome): void {
  routes.get("/api/tasks/home", async (c) => {
    const raw = c.req.query("limit");
    const limit = raw === undefined ? TASK_HOME_PAGE_SIZE : Number(raw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5) {
      return c.json({ error: "limit must be an integer from 1 to 5" }, 400);
    }
    c.header("Cache-Control", "no-store");
    return c.json(await read(limit));
  });
}
