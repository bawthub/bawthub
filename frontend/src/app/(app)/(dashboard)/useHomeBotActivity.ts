import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAppStore } from "@/lib/useAppStore";
import {
  mergeBotActivity,
  selectBotActivity,
  useRecentBotActivity,
  type RecentBotTurn,
} from "@/app/chat/activity/recentBotActivity";
import { readLastKnown, saveLastKnown } from "@/lib/lastKnown";
import { onAppEvent } from "@/lib/appEvents";

export function useHomeBotActivity(bots: readonly { slug: string }[]) {
  const userId = useAppStore((state) => state.selectedUser);
  const botSlugsKey = useMemo(() => bots.map((bot) => bot.slug).sort().join(","), [bots]);
  const live = useRecentBotActivity((state) => selectBotActivity(state, userId));
  const enabled = Boolean(userId && botSlugsKey);
  // Bootstrap history on entry. While connected, turn_start updates the shared
  // projection immediately; no timer or per-turn HTTP requests are needed.
  const { data, isPlaceholderData, dataUpdatedAt, errorUpdatedAt, refetch } = useQuery<{ turns: RecentBotTurn[] }>({
    queryKey: ["home-bot-activity", userId, botSlugsKey],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        user_id: userId,
        bot_ids: botSlugsKey,
        since_hours: "168",
        preview_chars: "20",
      });
      const res = await fetch(`/api/chat/turn-logs/recent-by-bot?${params}`, { cache: "no-store", signal });
      if (!res.ok) throw new Error(`Bot activity request failed: ${res.status}`);
      return res.json();
    },
    enabled,
    // The row starts in the order it had last time, not in the saved order.
    placeholderData: () => readLastKnown<{ turns: RecentBotTurn[] }>(userId, "bot-activity"),
    staleTime: Infinity,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: "always",
  });

  useEffect(() => {
    if (data && !isPlaceholderData) saveLastKnown(userId, "bot-activity", data);
  }, [data, isPlaceholderData, userId]);

  useEffect(() => {
    if (!enabled) return;
    // Repair missed starts after an SSE gap, also closing the initial
    // snapshot/subscription race. Browser focus alone does not refetch.
    const onConnected = () => { void refetch(); };
    return onAppEvent("app:resync", onConnected);
  }, [enabled, refetch]);

  const activity = useMemo(() => mergeBotActivity(data?.turns ?? [], live), [data, live]);
  /** When the server last answered or the read failed; 0 while only last time's list is shown. */
  return { activity, activityReadAt: Math.max(dataUpdatedAt, errorUpdatedAt) };
}
