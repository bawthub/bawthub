/**
 * Chat display preference: show or hide the changed-files (commit/diff)
 * summaries in bot chat — the per-turn card and the live bottom dock.
 *
 * Presentation only. Hiding renders nothing (no placeholder gap); change data
 * still loads, and full diffs stay reachable from the task page.
 */
import { usePreference } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/** Preferences key (persisted via usePreference). */
export const CHANGED_FILES_VISIBLE_KEY = ACCOUNT_PREF_KEYS.chatChangedFiles;

/** Shown by default — preserves the existing behavior. */
export const DEFAULT_CHANGED_FILES_VISIBLE = true;

export function useChangedFilesVisible() {
  return usePreference<boolean>(CHANGED_FILES_VISIBLE_KEY, DEFAULT_CHANGED_FILES_VISIBLE);
}
