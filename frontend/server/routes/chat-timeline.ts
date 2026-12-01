import { Hono } from "hono";
import { compress } from "hono/compress";
import type { AppEnv } from "../lib/env";
import { composeTimeline, timelineDetail, TimelineInputError } from "../lib/timelineComposition";
import { boundUser } from "../lib/identity/requestUser";

interface TimelineRouteDependencies {
  compose: typeof composeTimeline;
  detail: typeof timelineDetail;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** One user-scoped browser read. The proxy-auth identity wins over dev hints. */
export function createChatTimelineRoutes(deps: TimelineRouteDependencies = {
  compose: composeTimeline, detail: timelineDetail,
}) {
  const routes = new Hono<AppEnv>();
  routes.use("/api/chat/timeline", compress());
  routes.use("/api/chat/timeline", async (c, next) => {
    await next();
    c.header("Vary", "Accept-Encoding");
  });
  routes.get("/api/chat/timeline", async (c) => {
    const userId = boundUser(c, ...c.req.queries("userId") ?? []);
    if (userId instanceof Response) return userId;
    const bot = c.req.query("bot_id")?.trim();
    const tz = c.req.query("tz")?.trim() || "UTC";
    const session = c.req.query("session_id")?.trim() || null;
    const mode = c.req.query("mode") || "recent";
    const from = c.req.query("from_date") || null;
    const to = c.req.query("to_date") || null;
    const olderMonth = c.req.query("overview_before") || null;
    const fromTime = c.req.query("from_time");
    const toTime = c.req.query("to_time");
    const before = c.req.query("before_date");
    const start = c.req.query("from_utc"), end = c.req.query("to_utc");
    const page = before && start && end
      ? { before_date: before, from_utc: Number(start), to_utc: Number(end) } : undefined;
    if ((before !== undefined || start !== undefined || end !== undefined)
      && (!page || !DAY.test(page.before_date) || mode === "all"
        || !Number.isFinite(page.from_utc) || !Number.isFinite(page.to_utc) || page.to_utc <= page.from_utc)) {
      return c.json({ error: "Invalid timeline page scope" }, 400);
    }
    if (!bot || !["recent", "custom", "all"].includes(mode)
      || from && !DAY.test(from) || to && !DAY.test(to)
      || (fromTime !== undefined || toTime !== undefined) && mode !== "custom"
      || fromTime !== undefined && !CLOCK.test(fromTime) || toTime !== undefined && !CLOCK.test(toTime)
      || olderMonth && (mode !== "all" || !/^\d{4}-\d{2}-01$/.test(olderMonth))) {
      return c.json({ error: "Invalid timeline scope" }, 400);
    }
    try {
      return c.json(await deps.compose(userId, bot, session, tz, mode, from, to, undefined, olderMonth, { fromTime, toTime }, page));
    } catch (error) {
      if (error instanceof TimelineInputError) return c.json({ error: error.message }, 400);
      if (error instanceof RangeError) return c.json({ error: error.message }, 413);
      console.error("Timeline composition failed:", error);
      return c.json({ error: "Timeline unavailable" }, 502);
    }
  });
  routes.get("/api/chat/timeline/detail", async (c) => {
    const userId = boundUser(c, ...c.req.queries("userId") ?? []);
    if (userId instanceof Response) return userId;
    const bot = c.req.query("bot_id")?.trim();
    const session = c.req.query("session_id")?.trim() || null;
    const date = c.req.query("date")?.trim();
    const tz = c.req.query("tz")?.trim() || "UTC";
    const start = c.req.query("from_utc");
    const end = c.req.query("to_utc");
    const bounds = start !== undefined || end !== undefined
      ? { from_utc: Number(start), to_utc: Number(end) } : undefined;
    if (bounds && (!start || !end || !Number.isFinite(bounds.from_utc) || !Number.isFinite(bounds.to_utc) || bounds.to_utc <= bounds.from_utc)) {
      return c.json({ error: "Invalid timeline detail bounds" }, 400);
    }
    if (!bot || !date || !DAY.test(date)) return c.json({ error: "Invalid timeline detail scope" }, 400);
    try {
      return c.json(await deps.detail(userId, bot, session, tz, date, undefined, bounds));
    } catch (error) {
      if (error instanceof TimelineInputError) return c.json({ error: error.message }, 400);
      console.error("Timeline detail failed:", error);
      return c.json({ error: "Timeline detail unavailable" }, 502);
    }
  });
  return routes;
}

export const chatTimelineRoutes = createChatTimelineRoutes();
