import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePreferences } from "@/lib/preferences";
import { BOTS_QUERY_KEY, type BotRecord } from "@/lib/useBots";

import { useAppStore } from "@/lib/useAppStore";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/**
 * TASK-3318: `?remember=0` on a bot route (/chat/<bot>, /avatar/<bot>) shows
 * that bot without saving it as the user's last bot. Scripted tests open a
 * throwaway bot this way (the Android app's bawthub://open link) and leave the
 * user's own selection alone.
 */
export function routeRemembersBot(search: string): boolean {
  return new URLSearchParams(search).get("remember") !== "0";
}

/**
 * The one writer of the selected bot: the app store, and the saved "last bot"
 * unless `remember` is false. A slug the loaded bot list doesn't have is
 * ignored, so a typo or a deleted bot never becomes the saved choice
 * (TASK-3978). Under a bot route SelectRouteBot calls this from the URL.
 */
export function useSetSelectedBot() {
  const setSelectedBot = useAppStore((s) => s.setSelectedBot);
  const queryClient = useQueryClient();
  // Depend on the stable `set` function reference, NOT the whole prefs
  // object.  The provider's value object rebuilds whenever the underlying
  // store changes (because `get` closes over `store`), which would cause
  // effects keyed on this callback's identity to re-fire every prefs write
  // and trigger "Maximum update depth exceeded".
  const setPref = usePreferences().set;

  return useCallback(
    (botId: string, options?: { remember?: boolean }) => {
      const bots = queryClient.getQueryData<BotRecord[]>(BOTS_QUERY_KEY);
      if (bots && !bots.some((b) => b.slug === botId)) return;
      setSelectedBot(botId);
      if (options?.remember !== false) setPref(ACCOUNT_PREF_KEYS.selectedBot, botId);
    },
    [setSelectedBot, setPref, queryClient],
  );
}
