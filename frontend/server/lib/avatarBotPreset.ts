/**
 * TASK-3460: a bot lists or applies saved presets (outfits) for its avatar.
 *
 * The bot's avatar is the model linked to it (AvatarSettings.linkedBotSlug),
 * else the model the user shows (the `avatar-model-path` preference). Applying
 * stores what a Presets-panel pick stores and publishes `avatar_preset_changed`
 * so an open viewer applies it live; the viewer keeps the user's locked
 * settings (locks live on the device) and saves the result.
 */
import type { AvatarSettingsPreset, Prisma } from "@prisma/client";
import { AVATAR_MODEL_PREF_KEY } from "@/lib/avatarModelLive";
import { prisma } from "./prisma";
import { publishAvatarPresetChanged } from "./taskWrites/publish";

export class AvatarPresetError extends Error {
  constructor(message: string, readonly status: 400 | 404) { super(message); }
}

type Db = Pick<typeof prisma, "avatarSettings" | "avatarSettingsPreset" | "userPreference">;

function parsePref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "string" && value ? value : null;
  } catch {
    return raw;
  }
}

/** The model this bot wears for this user, or null when it has none. */
export async function botAvatarModel(db: Db, user: string, bot: string): Promise<string | null> {
  const linked = await db.avatarSettings.findFirst({ where: { linkedBotSlug: bot }, orderBy: { updatedAt: "desc" }, select: { modelPath: true } });
  if (linked) return linked.modelPath;
  const pref = await db.userPreference.findUnique({ where: { entityId_key: { entityId: user, key: AVATAR_MODEL_PREF_KEY } } });
  return parsePref(pref?.value);
}

const asRecord = <T>(value: Prisma.JsonValue | null | undefined): Record<string, T> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, T> : {};

function presetRow(p: AvatarSettingsPreset) {
  return {
    id: p.id, name: p.name,
    meshVisibility: asRecord<boolean>(p.meshVisibility),
    morphOverrides: asRecord<number>(p.morphOverrides),
    materialOverrides: p.materialOverrides && typeof p.materialOverrides === "object" ? p.materialOverrides as Record<string, unknown> : null,
  };
}

async function modelOrThrow(db: Db, user: string, bot: string): Promise<string> {
  const modelPath = await botAvatarModel(db, user, bot);
  if (!modelPath) throw new AvatarPresetError("You have no avatar model to dress: none is linked to you and the user hasn't picked one.", 404);
  return modelPath;
}

export async function listBotPresets(user: string, bot: string, db: Db = prisma) {
  const modelPath = await modelOrThrow(db, user, bot);
  const [presets, settings] = await Promise.all([
    db.avatarSettingsPreset.findMany({ where: { modelPath }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, description: true } }),
    db.avatarSettings.findUnique({ where: { modelPath }, select: { activePresetId: true } }),
  ]);
  const active = presets.find((p) => p.id === settings?.activePresetId)?.name ?? null;
  // Bots choose by what a preset wears, so each comes with its description.
  return { modelPath, presets: presets.map((p) => (p.description ? { name: p.name, description: p.description } : { name: p.name })), active };
}

export async function applyBotPreset(user: string, bot: string, name: unknown, db: Db = prisma, publish = publishAvatarPresetChanged) {
  if (typeof name !== "string" || !name.trim()) throw new AvatarPresetError("preset (a name) is required", 400);
  const modelPath = await modelOrThrow(db, user, bot);
  const presets = await db.avatarSettingsPreset.findMany({ where: { modelPath }, orderBy: { sortOrder: "asc" } });
  const wanted = name.trim().toLowerCase();
  const preset = presets.find((p) => p.name.trim().toLowerCase() === wanted);
  if (!preset) {
    const names = presets.map((p) => p.name).join(", ") || "none saved";
    throw new AvatarPresetError(`No preset named "${name.trim()}". Presets: ${names}`, 404);
  }
  const row = presetRow(preset);
  const current = await db.avatarSettings.findUnique({ where: { modelPath } });
  // Same shape a Presets-panel pick saves: preset mesh over the current
  // visibility, the preset's morphs and materials, and the active id.
  const data = {
    meshVisibility: { ...asRecord<boolean>(current?.meshVisibility), ...row.meshVisibility },
    morphOverrides: row.morphOverrides,
    materialOverrides: (row.materialOverrides ?? undefined) as Prisma.InputJsonValue | undefined,
    activePresetId: preset.id,
  };
  await db.avatarSettings.upsert({ where: { modelPath }, create: { modelPath, ...data }, update: data });
  await publish({ _type: "avatar_preset_changed", user_id: user, at: Date.now(), modelPath, preset: row, by: bot });
  return { modelPath, applied: preset.name, presets: presets.map((p) => p.name) };
}
