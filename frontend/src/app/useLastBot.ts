"use client";

/**
 * useLastBot — read the last-touched bot from user prefs.
 *
 * Pure read. Never writes. The pref is written by `BotShellLayout` on
 * `/[surface]/[bot]` mounts and by `useNavigateToBot` when switching bots.
 *
 * Useful for components rendered on non-bot routes (e.g. global header,
 * dashboard tiles) that want to link to "your bot" — they read this and build
 * `/chat/<slug>` links from it.
 */

import { unsafeBotSlug, type BotSlug } from "@/lib/botSlug";
import { usePreferences } from "@/lib/preferences";
import { LAST_BOT_PREF_KEY } from "./prefKeys";
// Re-export from the SOURCE module (not the local binding) for back-compat.
// `export { LAST_BOT_PREF_KEY }` (re-exporting the imported local name) from a
// "use client" module makes the SWC transform drop the local binding, so the
// in-module use below throws `LAST_BOT_PREF_KEY is not defined`. A direct
// `export … from` is a pure re-export and leaves the local import untouched.
// Server-side callers should still import from `@/app/prefKeys` directly.
export { LAST_BOT_PREF_KEY } from "./prefKeys";

export function useLastBot(): BotSlug | null {
  const saved = usePreferences().get<string>(LAST_BOT_PREF_KEY, "");
  const trimmed = saved.trim();
  return trimmed ? unsafeBotSlug(trimmed) : null;
}
