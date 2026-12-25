import { useMemo } from "react";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { usePreferences } from "@/lib/preferences";
import { useBots } from "@/lib/useBots";
import { HOME_PINNED_BOTS_KEY, pinnedFirst, readHomePins, sortBotsByRecentActivity, visibleHomeBots } from "./homeBotGroups";
import { useHomeBotActivity } from "./useHomeBotActivity";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/**
 * Home's bot order, shared with the phone app's share and launcher shortcuts:
 * hidden bots left out, pinned bots first, then working bots and the most
 * recently active, with the saved bot order breaking ties.
 * `enabled: false` skips the activity request (the order falls back to pins and saved order).
 */
export function useHomeBotOrder({ enabled = true }: { enabled?: boolean } = {}) {
  const { bots, isLoading } = useBots();
  const prefs = usePreferences();
  const hiddenBots = prefs.get<unknown>(ACCOUNT_PREF_KEYS.hiddenBots, []);
  const visibleBots = useMemo(() => visibleHomeBots(bots, hiddenBots), [bots, hiddenBots]);
  const order = useBotOrder();
  const activity = useHomeBotActivity(enabled ? bots : []);
  const busyIds = useStreamingBotIds();
  const pinsRaw = prefs.get<unknown>(HOME_PINNED_BOTS_KEY, []);
  const pins = useMemo(() => readHomePins(pinsRaw), [pinsRaw]);
  const sortedBots = useMemo(() => pinnedFirst(sortBotsByRecentActivity(
    sortBySavedOrder(visibleBots, order), activity, busyIds,
  ), pins), [visibleBots, order, activity, busyIds, pins]);
  return { bots, isLoading, visibleBots, sortedBots, pins, busyIds, activityReady: activity.size > 0 };
}
