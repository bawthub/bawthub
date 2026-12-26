/** The bot color palette. */
import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import type { AppEnv } from "../lib/env";
import { publishBotColorsChanged } from "../lib/taskWrites/publish";

export const botColorRoutes = new Hono<AppEnv>();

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

botColorRoutes.get("/api/bot-colors", async (c) => {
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

botColorRoutes.post("/api/bot-colors", async (c) => {
  try {
    const body = await c.req.json();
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

botColorRoutes.put("/api/bot-colors/:richName", async (c) => {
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

botColorRoutes.delete("/api/bot-colors/:richName", async (c) => {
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
