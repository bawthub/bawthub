import { useEffect, useEffectEvent } from "react";
import { useAppStore } from "@/lib/useAppStore";
import { routeRemembersBot, useSetSelectedBot } from "@/app/useSetSelectedBot";

/**
 * Selects the bot in the URL. The URL is the source of truth on a bot route,
 * and this is deliberately ONE-WAY (route -> store): a two-way sync would race
 * the back button, bouncing the navigation while the store still holds the old
 * bot. BotShellLayout mounts it, ahead of the page, only for a bot that exists.
 */
export default function SelectRouteBot({ slug }: { slug: string }) {
  const select = useSetSelectedBot();
  // The writer changes identity on some renders; select once per slug.
  const onSlug = useEffectEvent((bot: string) => select(bot, { remember: routeRemembersBot(window.location.search) }));
  useEffect(() => { onSlug(slug); }, [slug]);

  // TASK-3318: on a `?remember=0` visit the saved last bot differs from the
  // route's, so preferences arriving after the first render would switch the
  // page back to it. Keep the route's bot for this visit, without saving it.
  const selectedBot = useAppStore((s) => s.selectedBot);
  const setSelectedBot = useAppStore((s) => s.setSelectedBot);
  useEffect(() => {
    if (selectedBot !== slug && !routeRemembersBot(window.location.search)) setSelectedBot(slug);
  }, [slug, selectedBot, setSelectedBot]);
  return null;
}
