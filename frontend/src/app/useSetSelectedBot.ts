import { useCallback } from "react";
import { usePreferences } from "@/lib/preferences";

import { useAppStore } from "./useAppStore";
import { LAST_BOT_PREF_KEY } from "./prefKeys";


export function useSetSelectedBot() {
  const setSelectedBot = useAppStore((s) => s.setSelectedBot);
  // Depend on the stable `set` function reference, NOT the whole prefs
  // object.  The provider's value object rebuilds whenever the underlying
  // store changes (because `get` closes over `store`), which would cause
  // BotFromUrl's effect — keyed on this callback's identity — to re-fire
  // every prefs write and trigger "Maximum update depth exceeded".
  const setPref = usePreferences().set;

  return useCallback(
    (botId: string) => {
      setSelectedBot(botId);
      setPref(LAST_BOT_PREF_KEY, botId);
    },
    [setSelectedBot, setPref],
  );
}
