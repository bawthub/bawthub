/**
 * TASK-3889: `avatar_model_changed` frames carry the avatar a user picked on
 * another device. windowRelays relays them as this window event, the
 * preferences store takes the new value and an open viewer follows it.
 *
 * TASK-4741: `scope` says what it changed: everyone's `default`, one bot's
 * `pin` (null: unpinned), or what that bot wears just for `now`.
 */
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
export const AVATAR_MODEL_PREF_KEY = ACCOUNT_PREF_KEYS.avatarModel;

export type AvatarModelChange =
  | { scope: "default"; modelPath: string }
  | { scope: "pin"; bot: string; modelPath: string | null }
  | { scope: "now"; bot: string; modelPath: string };

export function parseAvatarModelChanged(detail: unknown): AvatarModelChange | null {
  const raw = detail as { _type?: unknown; modelPath?: unknown; bot?: unknown; scope?: unknown } | null;
  if (raw?._type !== "avatar_model_changed") return null;
  const modelPath = typeof raw.modelPath === "string" && raw.modelPath ? raw.modelPath : null;
  const scope = raw.scope ?? "default";
  if (scope === "default") return modelPath ? { scope, modelPath } : null;
  if (typeof raw.bot !== "string" || !raw.bot) return null;
  if (scope === "pin") return { scope, bot: raw.bot, modelPath };
  return scope === "now" && modelPath ? { scope, bot: raw.bot, modelPath } : null;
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
