"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import { useParams } from "@/lib/routing";
import { routeRemembersBot, useSetSelectedBot } from "@/app/useSetSelectedBot";
import { useKeepRouteBotSelected } from "@/app/useKeepRouteBotSelected";
import { useImageAttachments } from "@/app/chat/useImageAttachments";
import { useSharedImageIntake } from "@/app/chat/sharedImages";

/**
 * Drives the selected bot from the `/chat/[bot]` route segment. The URL is the
 * source of truth for chat: visiting /chat/<slug> — via a direct link,
 * bookmark, back/forward, or a switcher's router.push — selects that bot.
 *
 * This is intentionally ONE-WAY (route -> store). The UI switchers push the new
 * URL themselves (FloatingBotList, BotDropdown, …), which loops back through
 * here. A two-way store->URL sync would race the back button: on a back-nav the
 * committed store value is still the *old* bot, so the sync would bounce the
 * navigation before route->store reconciles.
 *
 * Slug validation lives in BotShellLayout, which mounts this only for a bot the
 * catalog knows; an unknown slug gets its not-found panel instead.
 *
 * Loop-avoidance mirrors the old BotFromUrl pattern: fire once per slug via a
 * ref guard, and read the latest setSelectedBot via useEffectEvent so it never
 * has to be an effect dep. (Every prefs write rebuilds that callback's
 * identity; in the dep array it would re-fire the effect forever.)
 */
export default function BotFromRoute() {
  const params = useParams<{ bot: string | string[] }>();
  const raw = Array.isArray(params.bot) ? params.bot[0] : params.bot;
  const botSlug = raw ? decodeURIComponent(raw) : "";

  const setSelectedBot = useSetSelectedBot();

  const handledSlugRef = useRef<string | null>(null);
  const applyBotFromRoute = useEffectEvent((slug: string) => {
    if (handledSlugRef.current === slug) return;
    handledSlugRef.current = slug;
    setSelectedBot(slug, { remember: routeRemembersBot(window.location.search) });
  });

  useEffect(() => {
    if (!botSlug) return;
    applyBotFromRoute(botSlug);
  }, [botSlug]);
  useKeepRouteBotSelected(botSlug);

  // TASK-2778: images shared from the OS share sheet land in this bot's
  // composer (attachments live in the per-bot store the composer reads).
  const { addFiles } = useImageAttachments(botSlug, { allowFiles: true });
  useSharedImageIntake(addFiles);

  return null;
}
