import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { boundUser } from "../lib/identity/requestUser";
import { isTaskRef } from "../lib/taskConversationValidation";
import { loadTaskRetro, loadWeeklyRetro, TaskRetroReadError } from "../lib/taskRetro";
import { RETRO_ROLES } from "../../src/lib/taskRetro";

const DAY = 86_400_000;
const MAX_DAYS = 92;
function utcDay(value: string | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

export function createTaskRetroRoutes(deps = { loadTaskRetro, loadWeeklyRetro }) {
  const routes = new Hono<AppEnv>();
  // Both need a sign-in, but the numbers are the whole installation's.
  routes.use("/api/tasks/retros/*", async (c, next) => { c.header("Cache-Control", "no-store"); await next(); });
  routes.get("/api/tasks/retros/weekly", async (c) => {
    const user = boundUser(c, ...c.req.queries("userId") ?? []);
    if (user instanceof Response) return user;
    const week = c.req.query("week");
    const from = c.req.query("from");
    const to = c.req.query("to");
    const list = (name: string) => [...new Set((c.req.query(name) ?? "").split(",").map((v) => v.trim()).filter(Boolean))];
    const filter = { bots: list("bots"), roles: list("roles") };
    if (filter.roles.some((r) => !(RETRO_ROLES as readonly string[]).includes(r))) {
      return c.json({ error: `roles must be from: ${RETRO_ROLES.join(", ")}.` }, 400);
    }
    let start: Date | null; let end: Date | null;
    if (from !== undefined || to !== undefined) {
      // TASK-2752: whole UTC days, from inclusive through to inclusive.
      start = utcDay(from); const last = utcDay(to);
      end = last && new Date(last.getTime() + DAY);
      if (!start || !end || end <= start || end.getTime() - start.getTime() > MAX_DAYS * DAY) {
        return c.json({ error: `from and to must be dates (YYYY-MM-DD, UTC), from ≤ to, at most ${MAX_DAYS} days.` }, 400);
      }
    } else {
      // Calendar week: Monday midnight UTC, half-open [start, start + 7d).
      start = utcDay(week);
      if (!start || start.getUTCDay() !== 1) return c.json({ error: "week must be a valid Monday (YYYY-MM-DD), UTC." }, 400);
      end = new Date(start.getTime() + 7 * DAY);
    }
    try {
      return c.json(await deps.loadWeeklyRetro(start.toISOString(), end.toISOString(), filter));
    } catch (e) { return failure(c, e); }
  });
  routes.get("/api/tasks/retros/task/:taskRef", async (c) => {
    const user = boundUser(c, ...c.req.queries("userId") ?? []);
    if (user instanceof Response) return user;
    const ref = c.req.param("taskRef");
    if (!isTaskRef(ref)) return c.json({ error: "Invalid task reference." }, 400);
    try { return c.json(await deps.loadTaskRetro(ref)); }
    catch (e) { return failure(c, e); }
  });
  return routes;
}
function failure(c: import("hono").Context<AppEnv>, e: unknown) {
  if (e instanceof TaskRetroReadError) return c.json({ error: e.message }, e.status);
  console.error("Task retro read failed:", e instanceof Error ? e.message : "Unknown error");
  return c.json({ error: "Usage is temporarily unavailable." }, 503);
}
export const taskRetroRoutes = createTaskRetroRoutes();
