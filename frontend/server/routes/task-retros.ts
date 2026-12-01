import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { boundUser } from "../lib/identity/requestUser";
import { isTaskRef } from "../lib/taskConversationValidation";
import { loadTaskRetro, loadWeeklyRetro, TaskRetroReadError } from "../lib/taskRetro";

export function createTaskRetroRoutes(deps = { loadTaskRetro, loadWeeklyRetro }) {
  const routes = new Hono<AppEnv>();
  routes.use("/api/tasks/retros/*", async (c, next) => { c.header("Cache-Control", "no-store"); await next(); });
  routes.get("/api/tasks/retros/weekly", async (c) => {
    const user = boundUser(c, ...c.req.queries("userId") ?? []);
    if (user instanceof Response) return user;
    const week = c.req.query("week");
    // Calendar week: Monday midnight UTC, half-open [start, start + 7d).
    const start = week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? new Date(`${week}T00:00:00.000Z`) : null;
    if (!start || !Number.isFinite(start.getTime()) || start.getUTCDay() !== 1
        || start.toISOString().slice(0, 10) !== week) return c.json({ error: "week must be a valid Monday (YYYY-MM-DD), UTC." }, 400);
    try {
      return c.json(await deps.loadWeeklyRetro(user, start.toISOString(), new Date(start.getTime() + 7 * 86400000).toISOString()));
    } catch (e) { return failure(c, e); }
  });
  routes.get("/api/tasks/retros/task/:taskRef", async (c) => {
    const user = boundUser(c, ...c.req.queries("userId") ?? []);
    if (user instanceof Response) return user;
    const ref = c.req.param("taskRef");
    if (!isTaskRef(ref)) return c.json({ error: "Invalid task reference." }, 400);
    try { return c.json(await deps.loadTaskRetro(ref, user)); }
    catch (e) { return failure(c, e); }
  });
  return routes;
}
function failure(c: import("hono").Context<AppEnv>, e: unknown) {
  if (e instanceof TaskRetroReadError) return c.json({ error: e.message }, e.status);
  console.error("Task retro read failed:", e instanceof Error ? e.message : "Unknown error");
  return c.json({ error: "Task retro temporarily unavailable." }, 503);
}
export const taskRetroRoutes = createTaskRetroRoutes();
