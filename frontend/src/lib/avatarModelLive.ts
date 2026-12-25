/**
 * TASK-3889: `avatar_model_changed` frames carry the avatar a user picked on
 * another device. windowRelays relays them as this window event, the
 * preferences store takes the new value and an open viewer follows it.
 */
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
export const AVATAR_MODEL_CHANGED_WINDOW_EVENT = "app:avatar-model-changed";
export const AVATAR_MODEL_PREF_KEY = ACCOUNT_PREF_KEYS.avatarModel;

export function parseAvatarModelChanged(detail: unknown): string | null {
  const raw = detail as { _type?: unknown; modelPath?: unknown } | null;
  return raw?._type === "avatar_model_changed" && typeof raw.modelPath === "string" && raw.modelPath ? raw.modelPath : null;
}

/**
 * The saved avatar an open viewer should change to, or null to stay. `followed`
 * is the saved choice the viewer last acted on, so a stand-in shown because the
 * saved one is missing or broken isn't switched back and forth.
 */
export function avatarToFollow(
  saved: string,
  followed: string,
  models: readonly { path: string }[],
  modelsLoaded: boolean,
): string | null {
  if (!saved || saved === followed) return null;
  return modelsLoaded && !models.some((m) => m.path === saved) ? null : saved;
}
