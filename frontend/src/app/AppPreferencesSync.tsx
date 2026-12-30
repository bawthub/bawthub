"use client";

/**
 * AppPreferencesSync — mounts once inside the app shell and reconciles the
 * server-side PreferencesContext into the Zustand AppStore.
 *
 * Load order:
 *  1. Zustand persist hydrates selectedBot/User from localStorage
 *     synchronously, so the UI has values immediately on every page load.
 *  2. This component waits for the async server-prefs fetch to finish, then
 *     lets server values win (a user's server-saved selection beats a stale
 *     localStorage entry from another device or browser).
 *  3. Once the bots list is available, if selectedBot is still empty or no
 *     longer valid (bot was deleted), it falls back to the first coordinator,
 *     or the first bot when there is none.
 *
 * This is the *only* place that fallback logic lives (`repairedSelection`,
 * which the bare /chat page also uses).
 *
 * The selected USER is not synced here (TASK-1337): its one validated source
 * is src/lib/selectedUser.ts, resolved by UserGate before the app mounts. A
 * stale server-pref or legacy value must never re-select a user afterwards.
 */

import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { useMinimumTextSize } from "@/lib/minimumTextSize";
import { usePreferences } from "@/lib/preferences";
import { useBots } from "@/lib/useBots";
import { useToolChipColorSync } from "@/lib/useToolChipColors";
import { useAppStore } from "@/lib/useAppStore";
import { botAliasTarget, type RoutableBot } from "./(app)/(fullscreen)/_botShell/botRouteState";
import { followRenamedBots, showCurrentBots } from "./followRenamedBots";
import { useSetSelectedBot } from "./useSetSelectedBot";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

export interface ServerSelectionPatch {
  selectedBot?: string;
  selectedAvatarModel?: string;
}

/** Server-saved selections to apply on load. Deliberately has no user field. */
export function serverSelectionPatch(get: <T>(key: string, fallback: T) => T): ServerSelectionPatch {
  const patch: ServerSelectionPatch = {};
  const bot = get<string>(ACCOUNT_PREF_KEYS.selectedBot, "");
  const avatarModel = get<string>(ACCOUNT_PREF_KEYS.avatarModel, "");
  if (bot) patch.selectedBot = bot;
  if (avatarModel) patch.selectedAvatarModel = avatarModel;
  return patch;
}

/**
 * The bot a missing or invalid saved selection should become, or null to leave
 * it. A saved retired slug follows its bot (TASK-1900). While aliases are
 * unreadable a saved slug might be one, so it is left rather than replaced
 * with an arbitrary bot.
 */
export function repairedSelection(
  selectedBot: string,
  bots: readonly RoutableBot[],
  allBots: readonly RoutableBot[],
): string | null {
  if (bots.length === 0) return null;
  // A real bot stays selected even if inactive (hidden from the picker): only
  // a slug no bot owns is replaced (TASK-1902/1900).
  if (selectedBot && allBots.some((b) => b.slug === selectedBot)) return null;
  if (selectedBot) {
    const target = botAliasTarget(selectedBot, allBots);
    if (target) return target;
    if (allBots.some((b) => b.aliases === null)) return null;
  }
  // A coordinator is the bot to start with (TASK-4069).
  return (bots.find((b) => b.capabilities?.includes("coordinate")) ?? bots[0]).slug;
}

export default function AppPreferencesSync() {
  const prefs = usePreferences();
  const [minimumTextSize] = useMinimumTextSize();
  useLayoutEffect(() => {
    // One root variable updates roles, nested markdown and chat before paint.
    // The existing preference provider owns persistence and cross-tab sync.
    document.documentElement.style.setProperty("--minimum-text-size", `${minimumTextSize}px`);
    return () => { document.documentElement.style.removeProperty("--minimum-text-size"); };
  }, [minimumTextSize]);
  // TASK-1999: saved tool chip colors as root variables (Settings → Appearance).
  useToolChipColorSync();
  const { bots } = useBots();
  const { bots: allBots } = useBots({ includeInactive: true });
  const setSelectedBot = useAppStore((s) => s.setSelectedBot);
  const selectBot = useSetSelectedBot();
  const setSelectedAvatarModel = useAppStore((s) => s.setSelectedAvatarModel);

  // ── 1. One-time migration from legacy localStorage keys ──────────────────
  // useEffectEvent reads the latest setters without forcing them into the
  // effect's dep array. The migrate-only-once guard lives inside the event.
  const migratedRef = useRef(false);
  const migrateLegacy = useEffectEvent(() => {
    if (migratedRef.current) return;
    migratedRef.current = true;

    const current = useAppStore.getState();

    if (!current.selectedBot) {
      const legacy = localStorage.getItem(ACCOUNT_PREF_KEYS.selectedBot)?.trim() ?? "";
      if (legacy) setSelectedBot(legacy);
    }
  });
  useEffect(() => {
    migrateLegacy();
  }, []);

  // ── 2. Server prefs win once they finish loading ─────────────────────────
  const serverSyncedRef = useRef(false);
  const applyServerPrefs = useEffectEvent(() => {
    if (prefs.loading || serverSyncedRef.current) return;
    serverSyncedRef.current = true;

    const patch = serverSelectionPatch((key, fallback) => prefs.get(key, fallback));
    if (patch.selectedBot) setSelectedBot(patch.selectedBot);
    if (patch.selectedAvatarModel) setSelectedAvatarModel(patch.selectedAvatarModel);
  });
  useEffect(() => {
    applyServerPrefs();
  }, [prefs.loading]);

  // ── 3. Fallback to first bot when selection is missing or invalid ─────────
  useEffect(() => {
    if (bots.length === 0 || prefs.loading) return;
    const { selectedBot } = useAppStore.getState();
    const fallback = repairedSelection(selectedBot, bots, allBots);
    if (fallback === null) return;
    selectBot(fallback);
  }, [bots, allBots, prefs.loading, selectBot]);

  // What this browser keeps for a bot follows a change of its ID.
  useEffect(() => {
    followRenamedBots(allBots);
    showCurrentBots(allBots);
  }, [allBots]);

  return null;
}
