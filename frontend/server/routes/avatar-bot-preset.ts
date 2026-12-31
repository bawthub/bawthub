/**
 * TASK-3460: the `avatar_preset` MCP tool's backend (internal port,
 * service-authenticated). llm-bawt verifies the signed caller and passes its
 * user and bot.
 *
 * - GET  /internal/avatar-preset?user=&bot=: the avatars, the one shown, its presets and the active one.
 * - POST /internal/avatar-preset?user=&bot= {avatar?, preset?, setDefault?}: change the avatar (just for now,
 *   or the user's default), apply a preset, by name.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { AvatarPresetError, changeBotAvatar, listBotPresets } from "../lib/avatarBotPreset";
import { BOT_SLUG_RE } from "../../src/lib/botSlug";

const USER_ID = /^[A-Za-z0-9_.@:-]{1,128}$/;

function caller(c: { req: { query: (k: string) => string | undefined } }) {
  const user = c.req.query("user")?.trim();
  const bot = c.req.query("bot")?.trim();
  if (!user || !USER_ID.test(user) || !bot || !BOT_SLUG_RE.test(bot)) return null;
  return { user, bot };
}

function failure(err: unknown) {
  if (err instanceof AvatarPresetError) return { body: { error: err.message }, status: err.status };
  console.error("[avatar-preset] failed:", err instanceof Error ? err.name : "unknown");
  return { body: { error: "Failed to change the avatar" }, status: 500 as const };
}

export const internalAvatarBotPresetRoutes = new Hono<AppEnv>();

internalAvatarBotPresetRoutes.get("/internal/avatar-preset", async (c) => {
  const who = caller(c);
  if (!who) return c.json({ error: "user and bot are required" }, 400);
  try {
    return c.json(await listBotPresets(who.user, who.bot));
  } catch (err) {
    const { body, status } = failure(err);
    return c.json(body, status);
  }
});

internalAvatarBotPresetRoutes.post("/internal/avatar-preset", async (c) => {
  const who = caller(c);
  if (!who) return c.json({ error: "user and bot are required" }, 400);
  const body = await c.req.json().catch(() => null) as { avatar?: unknown; preset?: unknown; setDefault?: unknown } | null;
  try {
    return c.json(await changeBotAvatar(who.user, who.bot, { avatar: body?.avatar, preset: body?.preset, setDefault: body?.setDefault }));
  } catch (err) {
    const { body: error, status } = failure(err);
    return c.json(error, status);
  }
});
