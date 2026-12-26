/** The bell: list, create and mark read. */
import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import type { AppEnv } from "../lib/env";
import { boundUser } from "../lib/identity/requestUser";
import { isNotificationSeverity, unreadSeverityTotals, unreadTotal } from "@/lib/notificationSeverity";
import { notificationItem, publishNotificationRows, readUnreadByBot } from "../lib/notificationEvents";
import { kindFromMetadata } from "@/lib/notificationKind";

export const notificationRoutes = new Hono<AppEnv>();

notificationRoutes.get("/api/notifications", async (c) => {
  try {
    const entityId = boundUser(c, ...c.req.queries("user_id") ?? [], ...c.req.queries("userId") ?? []);
    if (entityId instanceof Response) return entityId;
    const limit = Math.min(parseInt(c.req.query("limit") || "30", 10) || 30, 100);
    // TASK-3183: windows patch this from notification_changed events and keep
    // whichever is newer; this clock is the events' clock.
    const asOf = Date.now();

    const [rows, unreadByBot] = await Promise.all([
      prisma.botReplyNotification.findMany({
        where: { entityId }, orderBy: { createdAt: "desc" }, take: limit,
      }),
      readUnreadByBot(entityId),
    ]);

    return c.json({
      unreadCount: unreadTotal(unreadSeverityTotals(unreadByBot)), // legacy clients
      unreadByBot,
      asOf,
      items: rows.map(notificationItem),
    });
  } catch (err) {
    console.error("GET /api/notifications error:", err);
    return c.json({ error: "Failed to load notifications" }, 500);
  }
});

notificationRoutes.post("/api/notifications", async (c) => {
  try {
    const body = await c.req.json();
    const { entityId: bodyEntityId, botId, turnId, title, body: notifBody, metadata, severity } = body;
    if (!botId || !title) return c.json({ error: "botId and title are required" }, 400);
    if (severity !== undefined && !isNotificationSeverity(severity)) {
      return c.json({ error: "severity must be INFO, WARNING, or CRITICAL" }, 400);
    }

    const resolvedEntityId = boundUser(c, bodyEntityId);
    if (resolvedEntityId instanceof Response) return resolvedEntityId;
    // Alerts come only from the authenticated Grafana hook, never this route.
    const kind = kindFromMetadata(metadata);
    const resolvedTurnId = turnId || `notif-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    await prisma.botReplyNotification.upsert({
      where: { entityId_turnId: { entityId: resolvedEntityId, turnId: resolvedTurnId } },
      create: { entityId: resolvedEntityId, botId, turnId: resolvedTurnId, title, body: notifBody ?? null, metadata: metadata ?? undefined, severity, kind },
      update: { botId, title, body: notifBody ?? null, metadata: metadata ?? undefined, severity, kind },
    });
    await publishNotificationRows(resolvedEntityId, { turnIds: [resolvedTurnId] });
    return c.json({ ok: true });
  } catch (err) {
    console.error("POST /api/notifications error:", err);
    return c.json({ error: "Failed to create notification" }, 500);
  }
});

/** Past this many stamped rows, mark-read sends one reload frame instead of id scopes. */
const MARK_READ_EVENT_MAX_IDS = 1000;

notificationRoutes.post("/api/notifications/mark-read", async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const entityId = boundUser(
      c, body.user_id, body.userId, ...c.req.queries("user_id") ?? [], ...c.req.queries("userId") ?? [],
    );
    if (entityId instanceof Response) return entityId;
    const bodyBotId = typeof body.bot_id === "string" ? body.bot_id : (typeof body.botId === "string" ? body.botId : "");
    const queryBotId = c.req.query("bot_id") || c.req.query("botId") || "";
    const botId = (bodyBotId || queryBotId).trim();
    const ids = Array.isArray(body.ids) ? body.ids.filter((v: unknown): v is string => typeof v === "string" && v.length > 0) : [];
    const markAll = body.all === true;
    const approvalRequestIds = body.approval_request_ids;
    if (approvalRequestIds !== undefined && (
      !Array.isArray(approvalRequestIds) || approvalRequestIds.length === 0 ||
      approvalRequestIds.length > 100 ||
      !approvalRequestIds.every((id: unknown) => typeof id === "string" && id.length > 0) ||
      markAll || botId || ids.length > 0
    )) {
      return c.json({ error: "approval_request_ids must be 1-100 IDs without another read scope" }, 400);
    }

    if (!markAll && ids.length === 0 && !botId && approvalRequestIds === undefined) {
      return c.json({ error: "Provide ids[], bot_id, approval_request_ids[], or { all: true }" }, 400);
    }

    const readAt = new Date();
    // TASK-3183 (codex r2 blocker 3, r3): one filtered UPDATE ... RETURNING id.
    // The event names exactly the rows this statement stamped, under the
    // request's full predicate plus readAt IS NULL: a row created or moved to
    // another bot concurrently is never in it, and rows another mark-read
    // already stamped are not returned.
    const stamped = await prisma.botReplyNotification.updateManyAndReturn({
      where: {
        entityId, readAt: null,
        ...(ids.length > 0 ? { id: { in: ids } } : {}),
        ...(botId ? { botId } : {}),
        ...(approvalRequestIds !== undefined ? { AND: [
          { metadata: { path: ["type"], equals: "approval" } },
          { OR: (approvalRequestIds as string[]).map((id) => ({ metadata: { path: ["requestId"], equals: id } })) },
        ] } : {}),
      },
      data: { readAt },
      select: { id: true },
    });
    const stampedIds = stamped.map((row) => row.id);
    const result = { count: stampedIds.length };
    if (stampedIds.length > MARK_READ_EVENT_MAX_IDS) {
      await publishNotificationRows(entityId, { reload: true });
    } else if (stampedIds.length > 0) {
      // The event's id lists are capped at 100; a longer list goes out as several scopes.
      for (let i = 0; i < stampedIds.length; i += 100) {
        await publishNotificationRows(entityId, { read: { read_at: readAt.toISOString(), ids: stampedIds.slice(i, i + 100) } });
      }
    }
    return c.json({ ok: true, updated: result.count });
  } catch (err) {
    console.error("POST /api/notifications/mark-read error:", err);
    return c.json({ error: "Failed to update notifications" }, 500);
  }
});
