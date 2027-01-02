/**
 * TASK-3460: a bot lists or applies saved presets (outfits) for its avatar.
 * TASK-4510: it also changes which avatar is shown.
 *
 * The avatar is the one pinned to the bot, else the user's default (the
 * `avatar-model-path` preference). The bot wears another one just for now, with
 * nothing saved (TASK-4992); asked for the default, it saves and publishes what
 * "Set default" does, so open viewers on every device follow. Asked to keep it, it pins it to
 * this bot alone (TASK-5113), also one just sent in chat. Applying a preset stores what a
 * Presets-panel pick stores and publishes `avatar_preset_changed` so an open
 * viewer applies it live; the viewer keeps the user's locked settings (locks
 * live on the device) and saves the result.
 */
import type { AvatarSettingsPreset, Prisma } from "@prisma/client";
import { AVATAR_MODEL_PREF_KEY } from "@/lib/avatarModelLive";
import type { MaterialOverrides } from "@/lib/avatarSettings";
import { AvatarFileError } from "@/lib/avatarFileCheck";
import { pinnedAvatar } from "@/lib/avatarPins";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { listAvatarModels } from "./avatarAssets";
import { parsePins } from "./avatarPins";
import { saveAvatarSettings } from "./avatarSettingsStore";
import { addUploadedAvatar } from "./avatarUpload";
import { patchPreferenceEntry } from "./preferenceEntry";
import { writeInOrder } from "./preferenceOrder";
import { prisma } from "./prisma";
import { publishAvatarModelChanged, publishAvatarPresetChanged } from "./taskWrites/publish";

export class AvatarPresetError extends Error {
  constructor(message: string, readonly status: 400 | 404) { super(message); }
}

type Db = Pick<typeof prisma, "avatarSettings" | "avatarSettingsPreset" | "userPreference" | "$transaction" | "$queryRaw">;

function parsePref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "string" && value ? value : null;
  } catch {
    return raw;
  }
}

/** The avatar pinned to `bot`, or null. One this install no longer has doesn't count. */
async function pinnedModel(db: Db, user: string, bot: string, models: readonly { path: string }[]): Promise<string | null> {
  const row = await db.userPreference.findUnique({ where: { entityId_key: { entityId: user, key: ACCOUNT_PREF_KEYS.avatarPins } } });
  const pin = pinnedAvatar(parsePins(row?.value), bot);
  return models.some((m) => m.path === pin) ? pin : null;
}

/** The user's default avatar, or null when they haven't picked one. */
async function defaultModel(db: Db, user: string): Promise<string | null> {
  const pref = await db.userPreference.findUnique({ where: { entityId_key: { entityId: user, key: AVATAR_MODEL_PREF_KEY } } });
  return parsePref(pref?.value);
}

/** A name as someone says it: no case, spaces, punctuation or "(VRM)" ending. */
const spoken = (name: string) => name.replace(/\s*\((?:vrm|fbx|glb|gltf)\)\s*$/i, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The one row called `name`; otherwise an error naming the choices, never a guess. */
function pickByName<T extends { name: string }>(rows: readonly T[], name: unknown, kind: "avatar" | "preset"): T {
  if (typeof name !== "string" || !name.trim()) throw new AvatarPresetError(`${kind} must be a name`, 400);
  const wanted = name.trim();
  const exact = rows.filter((r) => r.name.trim().toLowerCase() === wanted.toLowerCase());
  const found = exact.length ? exact : rows.filter((r) => spoken(wanted) !== "" && spoken(r.name) === spoken(wanted));
  if (found.length === 1) return found[0];
  const names = (rows_: readonly T[]) => rows_.map((r) => r.name).join(", ") || "none saved";
  const Kind = kind === "avatar" ? "Avatars" : "Presets";
  if (found.length) throw new AvatarPresetError(`More than one ${kind} matches "${wanted}": ${names(found)}`, 400);
  throw new AvatarPresetError(`No ${kind} named "${wanted}". ${Kind}: ${names(rows)}`, 404);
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

const avatarName = (models: readonly { name: string; path: string }[], path: string | null) =>
  models.find((m) => m.path === path)?.name ?? null;

export async function listBotPresets(user: string, bot: string, db: Db = prisma, listModels = listAvatarModels) {
  const models = listModels();
  const avatars = models.map((m) => m.name);
  const modelPath = await pinnedModel(db, user, bot, models) ?? await defaultModel(db, user);
  if (!modelPath) return { avatar: null, avatars, presets: [], active: null };
  const [presets, settings] = await Promise.all([
    db.avatarSettingsPreset.findMany({ where: { modelPath }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, description: true } }),
    db.avatarSettings.findUnique({ where: { modelPath }, select: { activePresetId: true } }),
  ]);
  const active = presets.find((p) => p.id === settings?.activePresetId)?.name ?? null;
  // Bots choose by what a preset wears, so each comes with its description.
  return { avatar: avatarName(models, modelPath), avatars, presets: presets.map((p) => (p.description ? { name: p.name, description: p.description } : { name: p.name })), active };
}

const PUBLISH = { model: publishAvatarModelChanged, preset: publishAvatarPresetChanged };

/** A chat upload llm-bawt has checked this user sent this bot. */
export interface AvatarUpload { asset: string; filename: string }

async function addUpload(upload: AvatarUpload, add: typeof addUploadedAvatar) {
  try {
    return await add(upload);
  } catch (err) {
    if (err instanceof AvatarFileError) throw new AvatarPresetError(err.message, 400);
    throw err;
  }
}

/** Change the avatar, put a preset on, or both. Both names are checked before anything is saved. */
export async function changeBotAvatar(
  user: string, bot: string,
  change: { avatar?: unknown; preset?: unknown; setDefault?: unknown; keep?: unknown; upload?: AvatarUpload },
  db: Db = prisma, publish: typeof PUBLISH = PUBLISH, listModels = listAvatarModels, add = addUploadedAvatar,
) {
  const { avatar, preset: presetName, upload } = change;
  const setDefault = change.setDefault === true;
  const keep = change.keep === true;
  if (upload && (avatar !== undefined || presetName !== undefined)) throw new AvatarPresetError("Add the file on its own, without avatar or preset", 400);
  if (setDefault && !upload && avatar === undefined) throw new AvatarPresetError("Setting the default needs avatar=<name>", 400);
  if (keep && !upload && avatar === undefined) throw new AvatarPresetError("Keeping an avatar needs avatar=<name>", 400);
  if (!upload && avatar === undefined && presetName === undefined) throw new AvatarPresetError("avatar or preset (a name) is required", 400);
  const sent = upload ? await addUpload(upload, add) : null;
  const models = listModels();
  const chosen = sent?.model ?? (avatar === undefined ? null : pickByName(models, avatar, "avatar"));
  const pin = await pinnedModel(db, user, bot, models);
  const usual = pin ?? await defaultModel(db, user);
  const modelPath = chosen?.path ?? usual;
  if (!modelPath) throw new AvatarPresetError("The user hasn't picked an avatar yet: pass avatar=<name> too.", 404);
  const presets = await db.avatarSettingsPreset.findMany({ where: { modelPath }, orderBy: { sortOrder: "asc" } });
  const preset = presetName === undefined ? null : pickByName(presets, presetName, "preset");

  if (chosen && setDefault) {
    const value = JSON.stringify(modelPath);
    await writeInOrder(user, undefined, [AVATAR_MODEL_PREF_KEY], async () => {
      await db.userPreference.upsert({
        where: { entityId_key: { entityId: user, key: AVATAR_MODEL_PREF_KEY } },
        create: { entityId: user, key: AVATAR_MODEL_PREF_KEY, value },
        update: { value },
      });
      // Published in the same order the choices were saved.
      await publish.model(user, modelPath);
    });
  }
  if (chosen && keep) {
    await patchPreferenceEntry(user, ACCOUNT_PREF_KEYS.avatarPins, bot, modelPath, db);
    await publish.model(user, modelPath, { scope: "pin", bot });
  }
  // Also after a new default: a view trying another one on goes to it. A pin stays on.
  if (chosen && (keep || !(setDefault && pin))) await publish.model(user, modelPath, { scope: "now", bot });
  if (preset) {
    const row = presetRow(preset);
    // Same shape a Presets-panel pick saves: preset mesh over the current
    // visibility, the preset's morphs and materials, and the active id.
    await saveAvatarSettings(modelPath, {
      morphOverrides: row.morphOverrides,
      ...(row.materialOverrides ? { materialOverrides: row.materialOverrides as unknown as MaterialOverrides } : {}),
      activePresetId: preset.id,
      merge: { meshVisibility: row.meshVisibility },
    }, db);
    await publish.preset({ _type: "avatar_preset_changed", user_id: user, at: Date.now(), modelPath, preset: row, by: bot });
  }
  return {
    avatar: chosen?.name ?? avatarName(models, modelPath),
    ...(sent ? { [sent.added ? "added" : "already_here"]: true } : {}),
    ...(chosen && keep ? { kept: true } : {}),
    ...(chosen && !setDefault && !keep && modelPath !== usual ? { just_for_now: true } : {}),
    ...(preset ? { applied: preset.name } : {}),
    presets: presets.map((p) => p.name),
  };
}
