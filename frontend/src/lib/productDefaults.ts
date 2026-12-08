/**
 * Product defaults for a fresh install (TASK-2896, TASK-2936).
 *
 * The values live in `productDefaults.generated.ts`, which
 * `scripts/sync-product-defaults.ts` rewrites from a reference install's saved
 * settings. Code reads them only through this module, so there is one copy.
 * Saved values always win: these are fallbacks for an account or instance that
 * never saved the setting.
 */
import { PRODUCT_DEFAULTS } from "./productDefaults.generated";

/** Per-account preference keys whose fallback comes from the reference install. */
export const SYNCED_ACCOUNT_PREFERENCE_KEYS = [
  "chat-action-tile-order-v2",
  "chat-inject-user-prefix",
  "chat-navigation-mode",
  "chat-reasoning-dock-max-height-vh",
  "chat-show-author-model",
  "chat-show-timeline",
  "chat-tool-card-auto-density",
  "chat-tool-card-density",
  "chat-tool-wrap",
] as const;

/** Instance-wide (`_global`) preference keys whose fallback comes from the reference install. */
export const SYNCED_GLOBAL_PREFERENCE_KEYS = ["tool-chip-colors", "tool-header-outline"] as const;

export type SyncedAccountPreferenceKey = (typeof SYNCED_ACCOUNT_PREFERENCE_KEYS)[number];
export type SyncedGlobalPreferenceKey = (typeof SYNCED_GLOBAL_PREFERENCE_KEYS)[number];

/** The fallback for a synced per-account preference, or `fallback` when none is shipped. */
export function accountPreferenceDefault<T>(key: SyncedAccountPreferenceKey, fallback: T): T {
  const value = (PRODUCT_DEFAULTS.accountPreferences as Record<string, unknown>)[key];
  return value === undefined ? fallback : structuredClone(value) as T;
}

/** The fallback for a synced instance-wide preference, or `fallback` when none is shipped. */
export function globalPreferenceDefault<T>(key: SyncedGlobalPreferenceKey, fallback: T): T {
  const value = (PRODUCT_DEFAULTS.globalPreferences as Record<string, unknown>)[key];
  return value === undefined ? fallback : structuredClone(value) as T;
}

export { PRODUCT_DEFAULTS };

/** Shared by the chat composer and the standalone composer. */
export const INJECT_USER_PREFIX_KEY = "chat-inject-user-prefix";
export const DEFAULT_INJECT_USER_PREFIX = accountPreferenceDefault(INJECT_USER_PREFIX_KEY, false);
