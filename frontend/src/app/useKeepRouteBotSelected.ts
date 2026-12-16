import { useEffect } from "react";

import { useAppStore } from "./useAppStore";
import { routeRemembersBot } from "./useSetSelectedBot";

/**
 * TASK-3318: on a `?remember=0` visit the saved last bot differs from the
 * route's bot, so the server preferences arriving after the first render
 * (AppPreferencesSync) would switch the page back to the saved bot. Keep the
 * route's bot selected for this visit, without saving it. Normal visits are
 * left to the existing one-way route -> store flow.
 */
export function useKeepRouteBotSelected(slug: string): void {
  const selectedBot = useAppStore((s) => s.selectedBot);
  const setSelectedBot = useAppStore((s) => s.setSelectedBot);
  useEffect(() => {
    if (!slug || selectedBot === slug) return;
    if (routeRemembersBot(window.location.search)) return;
    setSelectedBot(slug);
  }, [slug, selectedBot, setSelectedBot]);
}
