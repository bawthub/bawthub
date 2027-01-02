/**
 * TASK-3460: the `avatar_preset` MCP tool's backend (internal port,
 * service-authenticated). llm-bawt verifies the signed caller and passes its
 * user and bot.
 *
 * - GET  /internal/avatar-preset?user=&bot=: the avatars, the one shown, its presets and the active one.
 * - POST /internal/avatar-preset?user=&bot= {avatar?, preset?, setDefault?, keep?}: change the avatar (just for
 *   now, the user's default, or kept as this bot's own), apply a preset, by name.
 *   With {upload: {asset, filename}} instead of a name, add that chat upload as an avatar first (TASK-5113).
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { AvatarPresetError, changeBotAvatar, listBotPresets, type AvatarUpload } from "../lib/avatarBotPreset";
import { BOT_SLUG_RE } from "../../src/lib/botSlug";

const USER_ID = /^[A-Za-z0-9_.@:-]{1,128}$/;

/** The upload named in a request, null when there is none, undefined when it isn't one. */
function uploadIn(value: unknown): AvatarUpload | null | undefined {
  if (value === undefined || value === null) return null;
  const { asset, filename } = value as Partial<Record<string, unknown>>;
  if (typeof asset !== "string" || !/^ma_[A-Za-z0-9]{1,64}$/.test(asset)) return undefined;
  return { asset, filename: typeof filename === "string" ? filename : "" };
}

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
  const body = await c.req.json().catch(() => null) as Record<"avatar" | "preset" | "setDefault" | "keep" | "upload", unknown> | null;
  const upload = uploadIn(body?.upload);
  if (upload === undefined) return c.json({ error: "upload must name a stored chat upload" }, 400);
  try {
    return c.json(await changeBotAvatar(who.user, who.bot, {
      avatar: body?.avatar, preset: body?.preset, setDefault: body?.setDefault, keep: body?.keep, ...(upload ? { upload } : {}),
    }));
  } catch (err) {
    const { body: error, status } = failure(err);
    return c.json(error, status);
  }
});
