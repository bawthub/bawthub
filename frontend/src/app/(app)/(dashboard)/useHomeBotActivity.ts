import { APP_RESYNC_EVENT } from "@/app/chat/stream/appResync";
import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAppStore } from "@/app/useAppStore";
import {
  mergeBotActivity,
  selectBotActivity,
  useRecentBotActivity,
  type RecentBotTurn,
} from "@/app/chat/activity/recentBotActivity";

export function useHomeBotActivity(bots: readonly { slug: string }[]) {
  const userId = useAppStore((state) => state.selectedUser);
  const botSlugsKey = useMemo(() => bots.map((bot) => bot.slug).sort().join(","), [bots]);
  const live = useRecentBotActivity((state) => selectBotActivity(state, userId));
  const enabled = Boolean(userId && botSlugsKey);
  // Bootstrap history on entry. While connected, turn_start updates the shared
  // projection immediately; no timer or per-turn HTTP requests are needed.
  const { data, refetch } = useQuery({
    queryKey: ["home-bot-activity", userId, botSlugsKey],
    queryFn: async ({ signal }): Promise<{ turns: RecentBotTurn[] }> => {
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
    staleTime: Infinity,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: "always",
  });

  useEffect(() => {
    if (!enabled) return;
    // Repair missed starts after an SSE gap, also closing the initial
    // snapshot/subscription race. Browser focus alone does not refetch.
    const onConnected = () => { void refetch(); };
    window.addEventListener(APP_RESYNC_EVENT, onConnected);
    return () => window.removeEventListener(APP_RESYNC_EVENT, onConnected);
  }, [enabled, refetch]);

  return useMemo(() => mergeBotActivity(data?.turns ?? [], live), [data, live]);
}
