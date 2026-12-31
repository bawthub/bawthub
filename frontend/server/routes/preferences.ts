/** Per-user preferences, and the instance-wide tool chip colors stored beside them. */
import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { INITIAL_TOOL_CHIP_COLORS, isToolColorKey, sanitizeToolChipColors, type ToolColorKey, TOOL_CHIP_COLORS_PREF_KEY, TOOL_HEADER_OUTLINE_PREF_KEY } from "@/lib/toolChipColors";
import type { AppEnv } from "../lib/env";
import { guardedUser } from "../lib/identity/requestUser";
import { publishAvatarModelChanged } from "../lib/taskWrites/publish";
import { patchPreferenceEntry, PREFERENCE_ENTRY_PRUNERS } from "../lib/preferenceEntry";
import { writeInOrder } from "../lib/preferenceOrder";
import { ACCOUNT_PREF_KEYS, PREFERENCE_ORDER_HEADER } from "@/lib/prefKeys";
import { isAutomationSession } from "../lib/automationSession";
import { AVATAR_MODEL_PREF_KEY } from "@/lib/avatarModelLive";
import { avatarPins, pinnedAvatar } from "@/lib/avatarPins";

export const preferenceRoutes = new Hono<AppEnv>();

preferenceRoutes.get("/api/preferences", async (c) => {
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
preferenceRoutes.post("/api/preferences/initialize", async (c) => {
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

preferenceRoutes.put("/api/preferences", async (c) => {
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
preferenceRoutes.patch("/api/preferences/entry", async (c) => {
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
    if (key === ACCOUNT_PREF_KEYS.avatarPins) {
      void publishAvatarModelChanged(entityId, pinnedAvatar(avatarPins(value), entry), { scope: "pin", bot: entry });
    }
    return c.json({ value });
  } catch (err) {
    console.error("PATCH /api/preferences/entry error:", err);
    return c.json({ error: "Failed to save preference" }, 500);
  }
});

preferenceRoutes.delete("/api/preferences", async (c) => {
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

// TASK-1999: tool-type chip colors. One instance-wide JSON map
// (family -> { text?, bg? } as #rrggbb; a bare string is the older text-only
// form) in UserPreference.
// PUT changes only the families it names (null puts one back to its registry
// default), so two open windows never undo each other's colors.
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

preferenceRoutes.get("/api/preferences/tool-chip-colors", async (c) => {
  try {
    const [colors, outline] = await Promise.all([readToolChipColors(), readToolHeaderOutline()]);
    return c.json({ colors, outline });
  }
  catch (err) { console.error("GET /api/preferences/tool-chip-colors error:", err); return c.json({ error: "Failed to load tool chip colors" }, 500); }
});

preferenceRoutes.put("/api/preferences/tool-chip-colors", async (c) => {
  try {
    const body = await c.req.json().catch(() => null) as { colors?: unknown } | null;
    const raw = body?.colors;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return c.json({ error: "Expected { colors: { family: { text?, bg? } | null } }" }, 400);
    const reset = Object.keys(raw).filter((family) => (raw as Record<string, unknown>)[family] === null);
    const changed = sanitizeToolChipColors(raw);
    // Reject rather than silently drop: the client would show a color that was not saved.
    if (reset.some((family) => !isToolColorKey(family)) || Object.keys(changed).length + reset.length !== Object.keys(raw).length) return c.json({ error: "Unknown tool family or invalid color" }, 400);
    const colors = { ...await readToolChipColors(), ...changed };
    for (const family of reset) delete colors[family as ToolColorKey];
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

preferenceRoutes.put("/api/preferences/tool-header-outline", async (c) => {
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
