import { useCallback } from "react";
import { usePreferences } from "@/lib/preferences";

import { useAppStore } from "./useAppStore";
import { LAST_BOT_PREF_KEY } from "./prefKeys";

/**
 * TASK-3318: `?remember=0` on a bot route (/chat/<bot>, /avatar/<bot>) shows
 * that bot without saving it as the user's last bot. Scripted tests open a
 * throwaway bot this way (the Android app's bawthub://open link) and leave the
 * user's own selection alone.
 */
export function routeRemembersBot(search: string): boolean {
  return new URLSearchParams(search).get("remember") !== "0";
}

export function useSetSelectedBot() {
  const setSelectedBot = useAppStore((s) => s.setSelectedBot);
  // Depend on the stable `set` function reference, NOT the whole prefs
  // object.  The provider's value object rebuilds whenever the underlying
  // store changes (because `get` closes over `store`), which would cause
  // BotFromUrl's effect — keyed on this callback's identity — to re-fire
  // every prefs write and trigger "Maximum update depth exceeded".
  const setPref = usePreferences().set;

  return useCallback(
    (botId: string, options?: { remember?: boolean }) => {
      setSelectedBot(botId);
      if (options?.remember !== false) setPref(LAST_BOT_PREF_KEY, botId);
    },
    [setSelectedBot, setPref],
  );
}
