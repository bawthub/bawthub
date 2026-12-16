"use client";

import { useEffect } from "react";
import { useParams } from "@/lib/routing";
import { routeRemembersBot, useSetSelectedBot } from "@/app/useSetSelectedBot";
import { useKeepRouteBotSelected } from "@/app/useKeepRouteBotSelected";
import BotShellLayout from "../../_botShell/BotShellLayout";
import AvatarPage from "../page";

/**
 * `/avatar/<bot>`: the avatar viewer for one bot. Bot switchers on /avatar
 * navigate here (useNavigateToBot keeps the surface), so this route selects
 * the bot from the URL and renders the same viewer. BotShellLayout validates
 * the slug and shows its not-found panel for unknown bots.
 */
function SelectBotFromRoute() {
  const params = useParams<{ bot?: string | string[] }>();
  const raw = Array.isArray(params.bot) ? params.bot[0] : params.bot;
  const slug = raw ? decodeURIComponent(raw) : "";
  const setSelectedBot = useSetSelectedBot();
  useEffect(() => {
    if (slug) setSelectedBot(slug, { remember: routeRemembersBot(window.location.search) });
    // setSelectedBot changes identity on every prefs write; key on the slug only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  useKeepRouteBotSelected(slug);
  return null;
}

export default function AvatarBotPage() {
  return (
    <BotShellLayout surface="avatar">
      <SelectBotFromRoute />
      <AvatarPage />
    </BotShellLayout>
  );
}
