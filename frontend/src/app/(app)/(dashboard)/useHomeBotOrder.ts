import { useMemo } from "react";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { usePreferences } from "@/lib/preferences";
import { useBotsToDraw } from "@/lib/useBots";
import { HOME_PINNED_BOTS_KEY, pinnedFirst, readHomePins, sortBotsByRecentActivity } from "./homeBotGroups";
import { useHomeBotActivity } from "./useHomeBotActivity";
import { useHiddenBots } from "@/lib/hiddenBots";

/**
 * Home's bot order, shared with the phone app's share and launcher shortcuts:
 * hidden bots left out, pinned bots first, then working bots and the most
 * recently active, with the saved bot order breaking ties.
 * `enabled: false` skips the activity request (the order falls back to pins and saved order).
 */
export function useHomeBotOrder({ enabled = true }: { enabled?: boolean } = {}) {
  const { bots, isLoading } = useBotsToDraw();
  const prefs = usePreferences();
  const { hiddenBots } = useHiddenBots(bots);
  const visibleBots = useMemo(() => bots.filter((bot) => !hiddenBots.has(bot.slug)), [bots, hiddenBots]);
  const order = useBotOrder();
  const { activity, activityReadAt } = useHomeBotActivity(enabled ? bots : []);
  const busyIds = useStreamingBotIds();
  const pinsRaw = prefs.get<unknown>(HOME_PINNED_BOTS_KEY, []);
  const pins = useMemo(() => readHomePins(pinsRaw), [pinsRaw]);
  const sortedBots = useMemo(() => pinnedFirst(sortBotsByRecentActivity(
    sortBySavedOrder(visibleBots, order), activity, busyIds,
  ), pins), [visibleBots, order, activity, busyIds, pins]);
  return { bots, isLoading, visibleBots, sortedBots, pins, busyIds, activityReadAt };
}
