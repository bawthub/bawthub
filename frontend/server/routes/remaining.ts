/**
 * Remaining Prisma/hybrid API routes — ported from src/app/api/.
 *
 * Groups:
 *   Preferences:   GET/PUT/DELETE /api/preferences
 *   Notifications:  GET/POST /api/notifications, POST /api/notifications/mark-read
 *   Bot Colors:     GET/POST /api/bot-colors, PUT/DELETE /api/bot-colors/:richName
 *   Tool chips:     GET/PUT /api/preferences/tool-chip-colors, /api/preferences/tool-header-outline
 *   Clog:           GET/POST/DELETE /api/clog
 *   Avatar:         Settings, bone-mapping, presets, animation-triggers, animations, models, model-photos
 *   Uploads:        POST /api/uploads, GET /api/uploads/serve/*
 */

import { avatarModelsDir, avatarPhotosDir, readAvatarNames, writeAvatarNames } from "../lib/avatarAssets";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import fs from "node:fs";
import { writeFile, mkdir, unlink, rmdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { prisma } from "../lib/prisma";
import { INITIAL_TOOL_CHIP_COLORS, sanitizeToolChipColors, TOOL_CHIP_COLORS_PREF_KEY, TOOL_HEADER_OUTLINE_PREF_KEY } from "@/lib/toolChipColors";
import { resolveLlmUrl } from "../lib/llmUrl";
import type { AppEnv } from "../lib/env";
import { boundUser, guardedUser, requestUser } from "../lib/identity/requestUser";
import { isNotificationSeverity, unreadSeverityTotals, unreadTotal } from "@/lib/notificationSeverity";
import { notificationItem, publishNotificationRows, readUnreadByBot } from "../lib/notificationEvents";
import { publishAvatarModelChanged, publishBotColorsChanged } from "../lib/taskWrites/publish";
import { patchPreferenceEntry, PREFERENCE_ENTRY_PRUNERS } from "../lib/preferenceEntry";
import { writeInOrder } from "../lib/preferenceOrder";
import { PREFERENCE_ORDER_HEADER } from "@/lib/prefKeys";
import { isAutomationSession } from "../lib/automationSession";
import { kindFromMetadata } from "@/lib/notificationKind";
import { AVATAR_MODEL_PREF_KEY } from "@/lib/avatarModelLive";
import { publicErrorText } from "../lib/publicError";
import { keepCallLog, type CallLogLine } from "../lib/callLog";
import { ANONYMOUS_REPORTS, limitReports, logLine } from "../lib/reportSink";

export const remainingRoutes = new Hono<AppEnv>();

// ═══════════════════════════════════════════════════════════════════════
// PREFERENCES
// ═══════════════════════════════════════════════════════════════════════

remainingRoutes.get("/api/preferences", async (c) => {
  try {
    const entityId = guardedUser(c);
    const rows = await prisma.userPreference.findMany({ where: { entityId } });
    const prefs: Record<string, unknown> = {};
    for (const row of rows) {
      try { prefs[row.key] = JSON.parse(row.value); } catch { prefs[row.key] = row.value; }
    }
    c.header("X-BawtHub-Preference-Owner", entityId);
    return c.json(prefs);
  } catch (err) {
    console.error("GET /api/preferences error:", err);
    return c.json({ error: "Failed to load preferences" }, 500);
  }
});

// Legacy browser migrations must never overwrite an explicit choice made in
// another origin/tab after its bootstrap snapshot. The unique owner/key pair
// arbitrates concurrent initialization; update is deliberately empty.
remainingRoutes.post("/api/preferences/initialize", async (c) => {
  try {
    const entityId = guardedUser(c);
    const body = await c.req.json();
    if (body?.owner !== entityId) {
      return c.json({ error: "Preference owner changed or unavailable" }, 409);
    }
    if (typeof body.key !== "string" || !body.key.length || body.key.length > 200 || body.value === undefined) {
      return c.json({ error: "Expected a preference key and value" }, 400);
    }
    if (isAutomationSession(c)) {
      // Same answer as a first-writer-wins initialize, without the write.
      const existing = await prisma.userPreference.findUnique({ where: { entityId_key: { entityId, key: body.key } } });
      c.header("X-BawtHub-Preference-Owner", entityId);
      if (!existing) return c.json({ value: body.value });
      try { return c.json({ value: JSON.parse(existing.value) }); } catch { return c.json({ value: existing.value }); }
    }
    const row = await prisma.userPreference.upsert({
      where: { entityId_key: { entityId, key: body.key } },
      create: { entityId, key: body.key, value: JSON.stringify(body.value) },
      update: {},
    });
    c.header("X-BawtHub-Preference-Owner", entityId);
    let value: unknown;
    try { value = JSON.parse(row.value); } catch { value = row.value; }
    return c.json({ value });
  } catch (err) {
    console.error("POST /api/preferences/initialize error:", err);
    return c.json({ error: "Failed to initialize preference" }, 500);
  }
});

remainingRoutes.put("/api/preferences", async (c) => {
  try {
    const entityId = guardedUser(c);
    const body = await c.req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "Body must be a JSON object of { key: value } pairs" }, 400);
    }
    if (Object.keys(body).length === 0 || isAutomationSession(c)) return c.json({ ok: true });

    const values = body as Record<string, unknown>;
    await writeInOrder(entityId, c.req.header(PREFERENCE_ORDER_HEADER), Object.keys(values), async (keys) => {
      await prisma.$transaction(
        keys.map((key) => {
          const value = JSON.stringify(values[key]);
          return prisma.userPreference.upsert({
            where: { entityId_key: { entityId, key } },
            create: { entityId, key, value },
            update: { value },
          });
        }),
      );
      const avatarModel = keys.includes(AVATAR_MODEL_PREF_KEY) ? values[AVATAR_MODEL_PREF_KEY] : null;
      if (typeof avatarModel === "string" && avatarModel) {
        void publishAvatarModelChanged(entityId, avatarModel);
      }
    });
    return c.json({ ok: true });
  } catch (err) {
    console.error("PUT /api/preferences error:", err);
    return c.json({ error: "Failed to save preferences" }, 500);
  }
});

// TASK-3288: change ONE entry of an object-valued preference (a per-bot map),
// atomically on the server. A client never sends its whole copy of the map, so
// a window holding a stale copy can't drop entries it didn't know about.
// Body { key, entry, value }: value null removes the entry. Returns the saved map.
remainingRoutes.patch("/api/preferences/entry", async (c) => {
  try {
    const entityId = guardedUser(c);
    const body = await c.req.json().catch(() => null) as { key?: unknown; entry?: unknown; value?: unknown } | null;
    const key = body?.key;
    const entry = body?.entry;
    if (typeof key !== "string" || !key.length || key.length > 200 ||
        typeof entry !== "string" || !entry.length || entry.length > 200 || body?.value === undefined) {
      return c.json({ error: "Expected { key, entry, value }" }, 400);
    }
    // No value: the client keeps its own optimistic map, so several edits all stay local.
    if (isAutomationSession(c)) return c.json({ ok: true, stored: false });
    const saved = await patchPreferenceEntry(entityId, key, entry, body.value);
    const value = PREFERENCE_ENTRY_PRUNERS[key] ? await PREFERENCE_ENTRY_PRUNERS[key](entityId, key, entry, saved) : saved;
    return c.json({ value });
  } catch (err) {
    console.error("PATCH /api/preferences/entry error:", err);
    return c.json({ error: "Failed to save preference" }, 500);
  }
});

remainingRoutes.delete("/api/preferences", async (c) => {
  try {
    const entityId = guardedUser(c);
    const key = c.req.query("key");
    if (!key) return c.json({ error: "Missing ?key= parameter" }, 400);
    if (isAutomationSession(c)) return c.json({ ok: true });
    await writeInOrder(entityId, c.req.header(PREFERENCE_ORDER_HEADER), [key], () =>
      prisma.userPreference.deleteMany({ where: { entityId, key } }));
    return c.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/preferences error:", err);
    return c.json({ error: "Failed to delete preference" }, 500);
  }
});

// ═══════════════════════════════════════════════════════════════════════
// NOTIFICATIONS
// ═══════════════════════════════════════════════════════════════════════

remainingRoutes.get("/api/notifications", async (c) => {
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

remainingRoutes.post("/api/notifications", async (c) => {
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

remainingRoutes.post("/api/notifications/mark-read", async (c) => {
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

// ═══════════════════════════════════════════════════════════════════════
// BOT COLORS
// ═══════════════════════════════════════════════════════════════════════

const RICH_COLOR_HEX: Record<string, { label: string; hex: string }> = {
  magenta: { label: "Magenta", hex: "#d946ef" }, pink: { label: "Pink", hex: "#ec4899" },
  bright_magenta: { label: "Bright Magenta", hex: "#c026d3" }, purple: { label: "Purple", hex: "#a855f7" },
  blue: { label: "Blue", hex: "#3b82f6" }, bright_blue: { label: "Bright Blue", hex: "#0ea5e9" },
  indigo: { label: "Indigo", hex: "#6366f1" }, medium_purple: { label: "Medium Purple", hex: "#818cf8" },
  steel_blue: { label: "Steel Blue", hex: "#64748b" }, amber: { label: "Amber", hex: "#f59e0b" },
  dark_orange: { label: "Dark Orange", hex: "#d97706" }, orange3: { label: "Orange", hex: "#f97316" },
  teal: { label: "Teal", hex: "#14b8a6" }, dark_cyan: { label: "Dark Cyan", hex: "#0d9488" },
  rose: { label: "Rose", hex: "#f43f5e" }, hot_pink: { label: "Hot Pink", hex: "#f472b6" },
  cyan: { label: "Cyan", hex: "#06b6d4" }, bright_cyan: { label: "Bright Cyan", hex: "#22d3ee" },
  green: { label: "Green", hex: "#10b981" }, bright_green: { label: "Bright Green", hex: "#22c55e" },
  bright_yellow: { label: "Bright Yellow", hex: "#eab308" }, bright_red: { label: "Bright Red", hex: "#ef4444" },
  bright_black: { label: "Bright Black", hex: "#94a3b8" }, dark_gray: { label: "Dark Gray", hex: "#52525b" },
  grey37: { label: "Grey 37", hex: "#52525b" }, red: { label: "Red", hex: "#dc2626" },
  yellow: { label: "Yellow", hex: "#facc15" }, white: { label: "White", hex: "#e2e8f0" },
};

/**
 * TASK-3183: every open window patches its palette from `bot_colors_changed`
 * (the full list, as GET returns it) instead of re-reading it on a timer.
 * Best effort: the edit has committed; a window that misses it reloads on resync.
 */
async function announceBotColors(): Promise<void> {
  try {
    const at = Date.now();
    const colors = await prisma.botColorMapping.findMany({ orderBy: { sortOrder: "asc" } });
    await publishBotColorsChanged({ _type: "bot_colors_changed", at, colors: JSON.parse(JSON.stringify(colors)) });
  } catch (err) {
    console.warn("[bot-colors] change publish failed; windows reload on resync", err instanceof Error ? err.name : "unknown");
  }
}

remainingRoutes.get("/api/bot-colors", async (c) => {
  try {
    const asOf = Date.now(); // bot_colors_changed's clock (TASK-3183)
    const colors = await prisma.botColorMapping.findMany({ orderBy: { sortOrder: "asc" } });
    if (c.req.query("suggestions") === "true") {
      return c.json({ colors, suggestions: RICH_COLOR_HEX, asOf });
    }
    return c.json({ colors, asOf });
  } catch (err) {
    console.error("GET /api/bot-colors error:", err);
    return c.json({ error: "Failed to load colors" }, 500);
  }
});

remainingRoutes.post("/api/bot-colors", async (c) => {
  try {
    const body = await c.req.json();
    if (body.action === "sync-from-bots") {
      const llmUrl = await resolveLlmUrl();
      const res = await fetch(`${llmUrl}/v1/bots`, { cache: "no-store" });
      if (!res.ok) return c.json({ error: `Failed to fetch bots: ${res.status}` }, 502);
      const data = (await res.json()) as
        | Array<{ color?: string }>
        | { data?: Array<{ color?: string }>; bots?: Array<{ color?: string }> };
      const bots: Array<{ color?: string }> = Array.isArray(data) ? data : data.data ?? data.bots ?? [];
      const uniqueColors = new Set<string>();
      for (const bot of bots) if (bot.color) uniqueColors.add(bot.color.toLowerCase());
      let synced = 0;
      const existing = await prisma.botColorMapping.findMany({ select: { richName: true } });
      for (const richName of uniqueColors) {
        const known = RICH_COLOR_HEX[richName];
        if (!known) continue;
        await prisma.botColorMapping.upsert({
          where: { richName },
          create: { richName, label: known.label, hex: known.hex, sortOrder: existing.length + synced },
          update: {},
        });
        synced++;
      }
      if (synced > 0) await announceBotColors();
      return c.json({ synced, botColors: Array.from(uniqueColors) });
    }

    const { richName, label, hex, sortOrder } = body;
    if (!richName || !label || !hex) return c.json({ error: "richName, label, and hex are required" }, 400);
    if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return c.json({ error: "hex must be a valid 6-digit hex color" }, 400);
    const color = await prisma.botColorMapping.create({ data: { richName, label, hex, sortOrder: sortOrder ?? 0 } });
    await announceBotColors();
    return c.json(color, 201);
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2002") {
      return c.json({ error: "Color with that richName already exists" }, 409);
    }
    console.error("POST /api/bot-colors error:", err);
    return c.json({ error: "Failed to create color" }, 500);
  }
});

remainingRoutes.put("/api/bot-colors/:richName", async (c) => {
  try {
    const richName = c.req.param("richName");
    const body = await c.req.json();
    const { label, hex, sortOrder } = body;
    if (hex && !/^#[0-9a-fA-F]{6}$/.test(hex)) return c.json({ error: "hex must be a valid 6-digit hex color" }, 400);
    const data: Record<string, unknown> = {};
    if (label !== undefined) data.label = label;
    if (hex !== undefined) data.hex = hex;
    if (sortOrder !== undefined) data.sortOrder = sortOrder;
    const color = await prisma.botColorMapping.update({ where: { richName }, data });
    await announceBotColors();
    return c.json(color);
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2025") {
      return c.json({ error: "Color not found" }, 404);
    }
    console.error("PUT /api/bot-colors error:", err);
    return c.json({ error: "Failed to update color" }, 500);
  }
});

remainingRoutes.delete("/api/bot-colors/:richName", async (c) => {
  try {
    const richName = c.req.param("richName");
    await prisma.botColorMapping.delete({ where: { richName } });
    await announceBotColors();
    return c.json({ deleted: true });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2025") {
      return c.json({ error: "Color not found" }, 404);
    }
    console.error("DELETE /api/bot-colors error:", err);
    return c.json({ error: "Failed to delete color" }, 500);
  }
});

// ═══════════════════════════════════════════════════════════════════════
// CLOG (client console log ring buffer)
// ═══════════════════════════════════════════════════════════════════════

type ServerLogLevel = "log" | "info" | "warn" | "error" | "debug";

interface ServerLogEntry {
  receivedAt: number; ts: number; level: ServerLogLevel;
  text: string; url?: string; ua?: string; ip?: string;
}

const RING_SIZE = 1000;
const clogBuffer: ServerLogEntry[] = [];
const ALLOWED_LEVELS: ServerLogLevel[] = ["log", "info", "warn", "error", "debug"];

function coerceLevel(value: unknown): ServerLogLevel {
  return typeof value === "string" && (ALLOWED_LEVELS as string[]).includes(value) ? (value as ServerLogLevel) : "log";
}

const clogLimited = (who: string) => () => console.warn(`[clog] ${who} browsers rate-limited; some client logs were dropped`);
const anonymousClog = limitReports(ANONYMOUS_REPORTS, clogLimited("signed-out"));
/** A viewport trace or a full console batch is about 200 KB, sent up to every 400 ms. */
const userClog = limitReports({ maxBytes: 1_048_576, perMinute: 300 }, clogLimited("signed-in"));

remainingRoutes.post("/api/clog", (c, next) => (requestUser(c) ? userClog : anonymousClog)(c, next), async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ ok: false, error: "expected object" }, 400);
  const { entries, ua } = body as { entries?: unknown; ua?: unknown };
  if (!Array.isArray(entries)) return c.json({ ok: false, error: "entries must be an array" }, 400);

  const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || undefined;
  const receivedAt = Date.now();
  let accepted = 0;
  const lines: CallLogLine[] = [];

  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const text = typeof r.text === "string" ? r.text.slice(0, 8_000) : "";
    if (!text) continue;
    const ts = typeof r.ts === "number" && Number.isFinite(r.ts) ? r.ts : receivedAt;
    const level = coerceLevel(r.level);
    clogBuffer.push({ receivedAt, ts, level, text, url: typeof r.url === "string" ? r.url.slice(0, 512) : undefined, ua: typeof ua === "string" ? ua.slice(0, 256) : undefined, ip });
    if (clogBuffer.length > RING_SIZE) clogBuffer.splice(0, clogBuffer.length - RING_SIZE);
    accepted++;
    lines.push({ ts, text, ua: typeof ua === "string" ? ua.slice(0, 256) : undefined });
    const tag = `[clog ${level}]`;
    const where = typeof r.url === "string" ? r.url.slice(0, 512) : "?";
    // "%s": the first argument is a format string, and this text is the caller's.
    (console[level] || console.log)("%s", logLine(`${tag} ${where} — ${text}`));
  }
  const user = requestUser(c);
  if (user) await keepCallLog(user, lines);
  return c.json({ ok: true, accepted });
});

remainingRoutes.get("/api/clog", async (c) => {
  const limit = Math.min(parseInt(c.req.query("limit") || "500", 10) || 500, RING_SIZE);
  const since = parseInt(c.req.query("since") || "0", 10);
  const filtered = since > 0 ? clogBuffer.filter((e) => e.receivedAt > since) : clogBuffer;
  const sliced = filtered.slice(-limit);
  return c.json({ ok: true, count: sliced.length, total: clogBuffer.length, entries: sliced });
});

remainingRoutes.delete("/api/clog", (c) => {
  clogBuffer.length = 0;
  return c.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════════════
// AVATAR
// ═══════════════════════════════════════════════════════════════════════

// -- Settings --
remainingRoutes.get("/api/avatar/settings", async (c) => {
  const modelPath = c.req.query("modelPath");
  if (!modelPath) return c.json({ error: "modelPath is required" }, 400);
  const settings = await prisma.avatarSettings.findUnique({ where: { modelPath } });
  return c.json(settings ?? {});
});

remainingRoutes.put("/api/avatar/settings", async (c) => {
  const body = await c.req.json();
  const { modelPath, meshVisibility, morphOverrides, materialOverrides, armSpaceOffset, activePresetId, sceneSettings } = body;
  if (!modelPath) return c.json({ error: "modelPath is required" }, 400);
  const data = {
    meshVisibility: meshVisibility ?? {}, morphOverrides: morphOverrides ?? {},
    materialOverrides: materialOverrides ?? undefined, armSpaceOffset: armSpaceOffset ?? 0,
    activePresetId: activePresetId ?? null, sceneSettings: sceneSettings ?? undefined,
  };
  const settings = await prisma.avatarSettings.upsert({ where: { modelPath }, create: { modelPath, ...data }, update: data });
  return c.json(settings);
});

// -- Bone Mapping --
remainingRoutes.get("/api/avatar/bone-mapping", async (c) => {
  const modelPath = c.req.query("modelPath");
  if (!modelPath) return c.json({ error: "modelPath is required" }, 400);
  const record = await prisma.boneMapping.findUnique({ where: { modelPath } });
  return c.json(record ?? {});
});

remainingRoutes.put("/api/avatar/bone-mapping", async (c) => {
  const body = await c.req.json();
  const { modelPath, rigType, mapping, allBoneNames, morphTargets } = body;
  if (!modelPath) return c.json({ error: "modelPath is required" }, 400);
  const data = { rigType: rigType ?? "unknown", mapping: mapping ?? {}, allBoneNames: allBoneNames ?? null, morphTargets: morphTargets ?? null };
  const record = await prisma.boneMapping.upsert({ where: { modelPath }, create: { modelPath, ...data }, update: data });
  return c.json(record);
});

// -- Presets --
/** A preset's short description (what it wears), trimmed; blank clears it. */
const presetDescription = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : null;

remainingRoutes.get("/api/avatar/presets", async (c) => {
  const modelPath = c.req.query("modelPath");
  if (!modelPath) return c.json({ error: "modelPath is required" }, 400);
  const presets = await prisma.avatarSettingsPreset.findMany({ where: { modelPath }, orderBy: { sortOrder: "asc" } });
  return c.json(presets);
});

remainingRoutes.post("/api/avatar/presets", async (c) => {
  try {
    const body = await c.req.json();
    const { modelPath, name, description, meshVisibility, morphOverrides, materialOverrides, sortOrder } = body;
    if (!modelPath || !name) return c.json({ error: "modelPath and name are required" }, 400);
    const preset = await prisma.avatarSettingsPreset.create({
      data: { modelPath, name, description: presetDescription(description), meshVisibility: meshVisibility ?? {}, morphOverrides: morphOverrides ?? {}, materialOverrides: materialOverrides ?? undefined, sortOrder: sortOrder ?? 0 },
    });
    return c.json(preset, 201);
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2002") {
      return c.json({ error: "A preset with that name already exists for this model" }, 409);
    }
    return c.json({ error: "Failed to create preset" }, 500);
  }
});

remainingRoutes.put("/api/avatar/presets/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const body = await c.req.json();
    const data: Record<string, unknown> = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.description !== undefined) data.description = presetDescription(body.description);
    if (body.meshVisibility !== undefined) data.meshVisibility = body.meshVisibility;
    if (body.morphOverrides !== undefined) data.morphOverrides = body.morphOverrides;
    if (body.materialOverrides !== undefined) data.materialOverrides = body.materialOverrides;
    if (body.sortOrder !== undefined) data.sortOrder = Number(body.sortOrder);
    const preset = await prisma.avatarSettingsPreset.update({ where: { id }, data });
    return c.json(preset);
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2025") {
      return c.json({ error: "Preset not found" }, 404);
    }
    return c.json({ error: "Failed to update preset" }, 500);
  }
});

remainingRoutes.delete("/api/avatar/presets/:id", async (c) => {
  try {
    const id = c.req.param("id");
    await prisma.avatarSettingsPreset.delete({ where: { id } });
    return c.json({ deleted: true });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2025") {
      return c.json({ error: "Preset not found" }, 404);
    }
    return c.json({ error: "Failed to delete preset" }, 500);
  }
});

// -- Animation Triggers --
remainingRoutes.get("/api/avatar/animation-triggers", async (c) => {
  const rows = await prisma.avatarAnimation.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
  return c.json(rows.map((r) => ({ id: r.id, name: r.name, description: r.description, enabled: r.enabled, sort_order: r.sortOrder })));
});

remainingRoutes.post("/api/avatar/animation-triggers", async (c) => {
  try {
    const body = await c.req.json();
    const { name, description, enabled, sort_order } = body ?? {};
    if (typeof name !== "string" || !name.trim()) return c.json({ error: "name is required" }, 400);
    const row = await prisma.avatarAnimation.create({
      data: { name: name.trim(), description: typeof description === "string" ? description : null, enabled: typeof enabled === "boolean" ? enabled : true, sortOrder: Number.isFinite(sort_order) ? Number(sort_order) : 0 },
    });
    return c.json({ id: row.id, name: row.name, description: row.description, enabled: row.enabled, sort_order: row.sortOrder }, 201);
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2002") {
      return c.json({ error: "An animation with that name already exists" }, 409);
    }
    return c.json({ error: "Failed to create animation" }, 500);
  }
});

remainingRoutes.put("/api/avatar/animation-triggers/:id", async (c) => {
  try {
    const id = parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) return c.json({ error: "invalid id" }, 400);
    const body = await c.req.json();
    const data: Record<string, unknown> = {};
    if (typeof body?.name === "string" && body.name.trim()) data.name = body.name.trim();
    if (body?.description === null || typeof body?.description === "string") data.description = body.description;
    if (typeof body?.enabled === "boolean") data.enabled = body.enabled;
    if (Number.isFinite(body?.sort_order)) data.sortOrder = Number(body.sort_order);
    if (Object.keys(data).length === 0) return c.json({ error: "no fields to update" }, 400);
    const row = await prisma.avatarAnimation.update({ where: { id }, data });
    return c.json({ id: row.id, name: row.name, description: row.description, enabled: row.enabled, sort_order: row.sortOrder });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err) {
      const code = (err as { code: string }).code;
      if (code === "P2025") return c.json({ error: "Animation not found" }, 404);
      if (code === "P2002") return c.json({ error: "An animation with that name already exists" }, 409);
    }
    return c.json({ error: "Failed to update animation" }, 500);
  }
});

remainingRoutes.delete("/api/avatar/animation-triggers/:id", async (c) => {
  try {
    const id = parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) return c.json({ error: "invalid id" }, 400);
    await prisma.avatarAnimation.delete({ where: { id } });
    return c.json({ deleted: true });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2025") {
      return c.json({ error: "Animation not found" }, 404);
    }
    return c.json({ error: "Failed to delete animation" }, 500);
  }
});

// -- Animations (filesystem scan) --
function stemToName(stem: string): string {
  return stem.replace(/[_-]/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

remainingRoutes.get("/api/avatar/animations", (c) => {
  try {
    const animDir = path.join(avatarModelsDir(), "animations");
    if (!fs.existsSync(animDir)) return c.json([]);
    const entries = fs.readdirSync(animDir, { withFileTypes: true });
    const clips = entries
      .filter((e) => e.isFile() && path.extname(e.name).toLowerCase() === ".fbx")
      .map((e) => ({ name: stemToName(path.basename(e.name, path.extname(e.name))), path: `/models/animations/${e.name}` }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return c.json(clips);
  } catch (err) {
    console.error("GET /api/avatar/animations error:", err);
    return c.json([], 500);
  }
});

// -- Models (filesystem scan + Prisma name overrides) --
function modelPathToPhotoName(modelPath: string): string {
  const rel = modelPath.replace(/^\/models\//, "");
  const noExt = rel.replace(/\.[^/.]+$/, "");
  return noExt.replace(/\//g, "__");
}

remainingRoutes.get("/api/avatar/models", (c) => {
  try {
    const MODELS_DIR = avatarModelsDir();
    const PHOTOS_DIR = avatarPhotosDir();
    const SKIP_DIRS = new Set(["animations"]);

    let names: Record<string, string> = {};
    try { names = readAvatarNames(); } catch (err) { console.error("Couldn't read the avatar names; listing file names:", err); }

    const hasPhoto = (mp: string) => fs.existsSync(path.join(PHOTOS_DIR, `${modelPathToPhotoName(mp)}.jpg`));

    const models: { name: string; path: string; hasPhoto: boolean }[] = [];
    // A fresh install has no models yet: that is an empty list, not an error.
    if (!fs.existsSync(MODELS_DIR)) return c.json(models);
    const topEntries = fs.readdirSync(MODELS_DIR, { withFileTypes: true });

    for (const entry of topEntries) {
      if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if ([".vrm", ".glb", ".gltf"].includes(ext)) {
          const mp = `/models/${entry.name}`;
          models.push({ name: names[mp] ?? path.basename(entry.name, ext), path: mp, hasPhoto: hasPhoto(mp) });
        }
      }
    }
    for (const entry of topEntries) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      const subEntries = fs.readdirSync(path.join(MODELS_DIR, entry.name), { withFileTypes: true });
      for (const sub of subEntries) {
        if (!sub.isFile()) continue;
        const ext = path.extname(sub.name).toLowerCase();
        if ([".vrm", ".fbx", ".glb", ".gltf"].includes(ext)) {
          const mp = `/models/${entry.name}/${sub.name}`;
          models.push({ name: names[mp] ?? `${path.basename(sub.name, ext)} (${ext.slice(1).toUpperCase()})`, path: mp, hasPhoto: hasPhoto(mp) });
        }
      }
    }
    models.sort((a, b) => a.name.localeCompare(b.name));
    return c.json(models);
  } catch (err) {
    console.error("GET /api/avatar/models error:", err);
    return c.json([], 500);
  }
});

remainingRoutes.patch("/api/avatar/models", async (c) => {
  const body = await c.req.json();
  const modelPath = typeof body.path === "string" ? body.path : null;
  const newName = typeof body.newName === "string" ? body.newName.trim() : null;
  if (!modelPath || !newName) return c.json({ error: "Missing path or newName" }, 400);
  const safeName = newName.replace(/[\x00-\x1f]/g, "").trim();
  if (!safeName) return c.json({ error: "Invalid name" }, 400);
  let names: Record<string, string>;
  try {
    names = readAvatarNames();
  } catch (err) {
    console.error("PATCH /api/avatar/models: couldn't read the avatar names:", err);
    return c.json({ error: "Couldn't read the saved avatar names, so nothing was renamed." }, 500);
  }
  names[modelPath] = safeName;
  writeAvatarNames(names);
  return c.json({ name: safeName, path: modelPath });
});

remainingRoutes.delete("/api/avatar/models", async (c) => {
  const body = await c.req.json();
  const modelPath = typeof body.path === "string" ? body.path : null;
  if (!modelPath) return c.json({ error: "Missing path" }, 400);

  const MODELS_DIR = avatarModelsDir();
  if (!modelPath.startsWith("/models/")) return c.json({ error: "Invalid path" }, 400);
  const relativePath = modelPath.replace(/^\/models\//, "");
  const filePath = path.resolve(MODELS_DIR, relativePath);
  const contained = path.relative(path.resolve(MODELS_DIR), filePath);
  if (!contained || contained.startsWith("..") || path.isAbsolute(contained)) return c.json({ error: "Invalid path" }, 400);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return c.json({ error: "Model not found" }, 404);

  await unlink(filePath);
  const parentDir = path.dirname(filePath);
  if (parentDir !== MODELS_DIR) { try { await rmdir(parentDir); } catch { /* non-empty */ } }

  const photoPath = path.join(avatarPhotosDir(), `${modelPathToPhotoName(modelPath)}.jpg`);
  try { await unlink(photoPath); } catch { /* no photo */ }

  try {
    const names = readAvatarNames();
    if (names[modelPath]) { delete names[modelPath]; writeAvatarNames(names); }
  } catch (err) {
    console.error("Couldn't remove the deleted avatar's name:", err);
  }

  await prisma.$transaction([
    prisma.avatarSettings.deleteMany({ where: { modelPath } }),
    prisma.avatarSettingsPreset.deleteMany({ where: { modelPath } }),
    prisma.boneMapping.deleteMany({ where: { modelPath } }),
    prisma.avatarClipOverride.deleteMany({ where: { modelPath } }),
    prisma.avatarClipTuning.deleteMany({ where: { modelPath } }),
  ]);

  return c.json({ deleted: true, path: modelPath });
});

// TASK-1999: tool-type chip colors. One instance-wide JSON map
// (family -> { text?, bg? } as #rrggbb; a bare string is the older text-only
// form) in UserPreference.
// PUT replaces the whole map; missing families use the registry default.
// TASK-2896: an install that never saved one starts from the initial set.
const TOOL_CHIP_ENTITY = "_global";
async function readToolChipColors() {
  const row = await prisma.userPreference.findUnique({
    where: { entityId_key: { entityId: TOOL_CHIP_ENTITY, key: TOOL_CHIP_COLORS_PREF_KEY } },
  });
  if (!row) return sanitizeToolChipColors(INITIAL_TOOL_CHIP_COLORS);
  try { return sanitizeToolChipColors(JSON.parse(row.value)); } catch { return {}; }
}

// TASK-2026: tool-header text outline, stored beside the chip colors. Absent row = on (the TASK-1986 default look).
async function readToolHeaderOutline(): Promise<boolean> {
  const row = await prisma.userPreference.findUnique({
    where: { entityId_key: { entityId: TOOL_CHIP_ENTITY, key: TOOL_HEADER_OUTLINE_PREF_KEY } },
  });
  return row?.value !== "false";
}

remainingRoutes.get("/api/preferences/tool-chip-colors", async (c) => {
  try {
    const [colors, outline] = await Promise.all([readToolChipColors(), readToolHeaderOutline()]);
    return c.json({ colors, outline });
  }
  catch (err) { console.error("GET /api/preferences/tool-chip-colors error:", err); return c.json({ error: "Failed to load tool chip colors" }, 500); }
});

remainingRoutes.put("/api/preferences/tool-chip-colors", async (c) => {
  try {
    const body = await c.req.json().catch(() => null) as { colors?: unknown } | null;
    const raw = body?.colors;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return c.json({ error: "Expected { colors: { family: { text?, bg? } } }" }, 400);
    const colors = sanitizeToolChipColors(raw);
    // Reject rather than silently drop: the client would show a color that was not saved.
    if (Object.keys(colors).length !== Object.keys(raw).length) return c.json({ error: "Unknown tool family or invalid color" }, 400);
    const value = JSON.stringify(colors);
    await prisma.userPreference.upsert({
      where: { entityId_key: { entityId: TOOL_CHIP_ENTITY, key: TOOL_CHIP_COLORS_PREF_KEY } },
      create: { entityId: TOOL_CHIP_ENTITY, key: TOOL_CHIP_COLORS_PREF_KEY, value },
      update: { value },
    });
    return c.json({ colors });
  } catch (err) {
    console.error("PUT /api/preferences/tool-chip-colors error:", err);
    return c.json({ error: "Failed to save tool chip colors" }, 500);
  }
});

remainingRoutes.put("/api/preferences/tool-header-outline", async (c) => {
  try {
    const body = await c.req.json().catch(() => null) as { enabled?: unknown } | null;
    if (typeof body?.enabled !== "boolean") return c.json({ error: "Expected { enabled: boolean }" }, 400);
    const value = String(body.enabled);
    await prisma.userPreference.upsert({
      where: { entityId_key: { entityId: TOOL_CHIP_ENTITY, key: TOOL_HEADER_OUTLINE_PREF_KEY } },
      create: { entityId: TOOL_CHIP_ENTITY, key: TOOL_HEADER_OUTLINE_PREF_KEY, value },
      update: { value },
    });
    return c.json({ enabled: body.enabled });
  } catch (err) {
    console.error("PUT /api/preferences/tool-header-outline error:", err);
    return c.json({ error: "Failed to save tool header outline" }, 500);
  }
});

/** Room for a 10 MB image as base64 in JSON; each route still checks the image itself. */
const imageUploadLimit = bodyLimit({
  maxSize: 15 * 1024 * 1024,
  onError: (c) => c.json({ error: "File too large (max 10MB)" }, 413),
});

// -- Model Photos --
remainingRoutes.post("/api/avatar/model-photos", imageUploadLimit, async (c) => {
  const body = await c.req.json();
  const modelPath = typeof body.modelPath === "string" ? body.modelPath : null;
  const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : null;
  if (!modelPath || !dataUrl) return c.json({ error: "Missing modelPath or dataUrl" }, 400);
  const name = modelPathToPhotoName(modelPath);
  if (!name) return c.json({ error: "Invalid modelPath" }, 400);

  const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, "");
  const buffer = Buffer.from(base64, "base64");
  const PHOTOS_DIR = avatarPhotosDir();
  if (!existsSync(PHOTOS_DIR)) await mkdir(PHOTOS_DIR, { recursive: true });
  await writeFile(path.join(PHOTOS_DIR, `${name}.jpg`), buffer);
  return c.json({ photoUrl: `/model-photos/${name}.jpg` });
});

// ═══════════════════════════════════════════════════════════════════════
// UPLOADS (blob storage — imports from src/lib/)
// ═══════════════════════════════════════════════════════════════════════

// These routes import from the existing src/lib/ modules via @/ alias.
// The modules (uploads-server, storage) use Node.js APIs and are safe for Hono.

remainingRoutes.post("/api/uploads", imageUploadLimit, async (c) => {
  try {
    // Dynamic import — these modules may have Next.js-adjacent imports
    // that we want to fail gracefully rather than crash the server.
    const { ACCEPTED_TYPES, isBackendUnavailable, MAX_FILE_SIZE, persistImageBuffer } = await import("@/lib/uploads-server");

    const contentType = c.req.header("content-type") || "";
    let buffer: Buffer;
    let filename: string;
    let mimeType: string;

    if (contentType.includes("multipart/form-data")) {
      const formData = await c.req.formData();
      const file = formData.get("file") as File | null;
      if (!file) return c.json({ error: "file is required" }, 400);
      if (!ACCEPTED_TYPES.has(file.type)) return c.json({ error: `Unsupported type: ${file.type}` }, 400);
      if (file.size > MAX_FILE_SIZE) return c.json({ error: "File too large (max 10MB)" }, 400);
      buffer = Buffer.from(await file.arrayBuffer());
      filename = file.name || "upload";
      mimeType = file.type;
    } else {
      const body = await c.req.json();
      const { dataUrl, filename: fname } = body;
      if (!dataUrl || typeof dataUrl !== "string") return c.json({ error: "dataUrl is required" }, 400);
      const match = dataUrl.match(/^data:(image\/\w+);base64,(.+)$/);
      if (!match) return c.json({ error: "Invalid data URL format" }, 400);
      mimeType = match[1];
      if (!ACCEPTED_TYPES.has(mimeType)) return c.json({ error: `Unsupported type: ${mimeType}` }, 400);
      buffer = Buffer.from(match[2], "base64");
      if (buffer.length > MAX_FILE_SIZE) return c.json({ error: "File too large (max 10MB)" }, 400);
      filename = fname || "upload";
    }

    const taskId = c.req.query("taskId") || undefined;
    const projectId = c.req.query("projectId") || undefined;

    const result = await persistImageBuffer(buffer, mimeType, filename, { taskId, projectId });
    const { deduped: _deduped, ...response } = result;
    return c.json(response);
  } catch (err) {
    // Check for backend unavailable
    try {
      const { isBackendUnavailable } = await import("@/lib/uploads-server");
      if (isBackendUnavailable(err)) {
        return c.json({ error: "Upload storage backend unavailable; try again shortly" }, 503);
      }
    } catch { /* import failed */ }
    console.error("[uploads] Failed to process upload:", err);
    return c.json({ error: `Upload failed: ${publicErrorText(err, "uploads", "Unknown error")}` }, 500);
  }
});

remainingRoutes.get("/api/uploads/serve/*", async (c) => {
  const pathSegment = c.req.path.replace("/api/uploads/serve/", "");
  if (!pathSegment || pathSegment.includes("..")) {
    return new Response("Forbidden", { status: 403 });
  }
  try {
    const { getStorage, BlobNotFoundError, BlobBackendUnavailableError } = await import("@/lib/storage");
    const obj = await (await getStorage()).get(pathSegment);
    return new Response(new Uint8Array(obj.body), {
      headers: {
        "Content-Type": obj.contentType ?? "application/octet-stream",
        "Content-Length": String(obj.contentLength ?? obj.body.length),
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
      },
    });
  } catch (err) {
    try {
      const { BlobNotFoundError, BlobBackendUnavailableError } = await import("@/lib/storage");
      if (err instanceof BlobNotFoundError) return new Response("Not found", { status: 404 });
      if (err instanceof BlobBackendUnavailableError) return c.json({ error: "Storage backend unavailable" }, 503);
    } catch { /* import failed */ }
    return new Response("Server error", { status: 500 });
  }
});

// Docker & Unraid routes live in ./docker-unraid.ts (TASK-329).
