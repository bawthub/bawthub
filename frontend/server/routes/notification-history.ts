/**
 * TASK-2066: Grafana alerts into the bell, and read-only bell history for bots.
 *
 * - POST /api/hooks/grafana/alerts?user=<id> (public port, mounted before the
 *   /api/* identity chain): Grafana's webhook. Its own bearer token
 *   (lib/auth/alertHookToken.ts), never the service token. One entry per
 *   alert instance: a resolve turns its firing entry into a resolved one in
 *   place (TASK-3774). Read state and position never change, and a late or
 *   repeated firing changes nothing.
 * - GET /internal/notifications (internal port, service-authenticated): what
 *   was sent and when, for the MCP tool. Never marks anything read. The tool
 *   names the private bots its caller may not see in `exclude_bot` (TASK-4104).
 */
import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { alertHookAuth } from "../lib/auth/alertHookToken";
import { ALERT_BOT_ID, parseGrafanaPayload } from "../lib/grafanaAlerts";
import { isNotificationKind } from "@/lib/notificationKind";
import { publishNotificationRows } from "../lib/notificationEvents";

const USER_ID = /^[A-Za-z0-9_.@:-]{1,128}$/;

export const grafanaAlertHookRoutes = new Hono<AppEnv>();

grafanaAlertHookRoutes.post("/api/hooks/grafana/alerts", async (c) => {
  const auth = alertHookAuth(c.req.header("authorization"));
  if (auth === "unconfigured") return c.json({ error: "alert hook not configured" }, 503);
  if (auth === "denied") return c.json({ error: "invalid token" }, 401);
  const entityId = c.req.query("user")?.trim();
  if (!entityId || !USER_ID.test(entityId)) return c.json({ error: "user query parameter is required" }, 400);
  const entries = parseGrafanaPayload(await c.req.json().catch(() => null));
  if (entries.length === 0) return c.json({ error: "no keyable alerts in payload" }, 400);
  try {
    for (const { turnId, ...content } of entries) {
      await prisma.botReplyNotification.upsert({
        where: { entityId_turnId: { entityId, turnId } },
        create: { entityId, botId: ALERT_BOT_ID, turnId, kind: "alert", ...content },
        // The firing body stays: it says what was wrong.
        update: content.metadata.status === "resolved"
          ? { title: content.title, severity: content.severity, metadata: content.metadata }
          : {},
      });
    }
    await publishNotificationRows(entityId, { turnIds: entries.map((entry) => entry.turnId) });
    return c.json({ ok: true, recorded: entries.length });
  } catch (err) {
    console.error("POST /api/hooks/grafana/alerts error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to record alerts" }, 500);
  }
});

export const internalNotificationHistoryRoutes = new Hono<AppEnv>();

function time(value: string | undefined): Date | null | "bad" {
  if (!value) return null;
  const d = new Date(/^\d+$/.test(value) ? Number(value) * 1000 : value);
  return Number.isNaN(d.getTime()) ? "bad" : d;
}

internalNotificationHistoryRoutes.get("/internal/notifications", async (c) => {
  const entityId = c.req.query("user")?.trim();
  if (!entityId || !USER_ID.test(entityId)) return c.json({ error: "user is required" }, 400);
  const kind = c.req.query("kind");
  if (kind !== undefined && !isNotificationKind(kind)) return c.json({ error: "unknown kind" }, 400);
  const since = time(c.req.query("since"));
  const until = time(c.req.query("until"));
  if (since === "bad" || until === "bad") return c.json({ error: "since/until must be ISO time or Unix seconds" }, 400);
  const limit = Math.min(Math.max(parseInt(c.req.query("limit") || "20", 10) || 20, 1), 100);
  const pushId = c.req.query("push_id");
  const excludeBots = c.req.queries("exclude_bot") ?? [];

  const where: Prisma.BotReplyNotificationWhereInput = {
    entityId,
    ...(pushId ? { turnId: `push-${pushId}` } : {}),
    ...(kind ? { kind } : {}),
    ...(excludeBots.length ? { botId: { notIn: excludeBots } } : {}),
    ...(since || until ? { createdAt: { ...(since ? { gte: since } : {}), ...(until ? { lte: until } : {}) } } : {}),
  };
  try {
    const rows = await prisma.botReplyNotification.findMany({ where, orderBy: { createdAt: "desc" }, take: limit });
    return c.json({
      items: rows.map((row) => {
        const meta = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
          ? (row.metadata as Record<string, unknown>) : {};
        return {
          time: row.createdAt.toISOString(), kind: row.kind, severity: row.severity, bot: row.botId,
          title: row.title, body: row.body ? [...row.body].slice(0, 200).join("") : null,
          link: typeof meta.link === "string" ? meta.link : null,
          ...(row.kind === "alert" && typeof meta.status === "string" ? { status: meta.status } : {}),
          read: row.readAt !== null,
        };
      }),
    });
  } catch (err) {
    console.error("GET /internal/notifications error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to load notifications" }, 500);
  }
});
