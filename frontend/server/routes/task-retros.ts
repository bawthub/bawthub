import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { boundUser } from "../lib/identity/requestUser";
import { isTaskRef } from "../lib/taskConversationValidation";
import { loadTaskRetro, loadWeeklyRetro, TaskRetroReadError } from "../lib/taskRetro";
import { RETRO_ROLES } from "../../src/lib/taskRetro";
import { dayStart, localDay, shiftDay } from "../../src/lib/viewerTimeZone";

const DAY = 86_400_000;
const MAX_DAYS = 92;
function calendarDay(value: string | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && shiftDay(value, 0) === value ? value : null;
}
function isTimeZone(value: string): boolean {
  try { localDay(0, value); return true; } catch { return false; }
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
    // TASK-4821: days are the reader's own, midnight to midnight. A caller that names no zone means UTC.
    const timeZone = c.req.query("timeZone") ?? "UTC";
    if (!isTimeZone(timeZone)) return c.json({ error: "timeZone must be an IANA time zone." }, 400);
    let start: Date; let end: Date;
    if (c.req.query("range") === "24h") {
      // TASK-4819: exact times, ending now or at `end`.
      end = new Date(c.req.query("end") ?? Date.now());
      if (!Number.isFinite(end.getTime())) return c.json({ error: "end must be a date and time." }, 400);
      start = new Date(end.getTime() - DAY);
    } else if (from !== undefined || to !== undefined) {
      // TASK-2752: whole days, from inclusive through to inclusive.
      const first = calendarDay(from); const last = calendarDay(to);
      if (!first || !last || first > last || shiftDay(first, MAX_DAYS) <= last) {
        return c.json({ error: `from and to must be dates (YYYY-MM-DD), from ≤ to, at most ${MAX_DAYS} days.` }, 400);
      }
      start = new Date(dayStart(first, timeZone));
      end = new Date(dayStart(shiftDay(last, 1), timeZone));
    } else {
      // Calendar week, from Monday's midnight to the next one's.
      const monday = calendarDay(week);
      if (!monday || new Date(`${monday}T00:00:00Z`).getUTCDay() !== 1) return c.json({ error: "week must be a valid Monday (YYYY-MM-DD)." }, 400);
      start = new Date(dayStart(monday, timeZone));
      end = new Date(dayStart(shiftDay(monday, 7), timeZone));
    }
    try {
      return c.json(await deps.loadWeeklyRetro(start.toISOString(), end.toISOString(), filter, timeZone));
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
