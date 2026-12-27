"use client";

import { useMemo } from "react";
import { useBots } from "@/lib/useBots";
import { useActiveBot, useSelectedBot } from "@/app/useSelectedBot";
import { useBotRouteState } from "../(app)/(fullscreen)/_botShell/useBotRouteState";
import { useMultiResize } from "./useMultiResize";
import { useSplitLayout, useSplitView } from "./useSplitView";
import { resolvePanes } from "./splitPanes";
import { isChatSurface } from "@/lib/workspaceRoutes";

/** The chat routes' split: which panes are on screen and how big each is. */
export function useChatSplitState(pathname: string) {
  const { bots } = useBots();
  const urlBot = useActiveBot() ?? "";
  const extraPanes = useSplitView((state) => state.extraPanes);
  const pinnedBot = useSplitView((state) => state.pinnedBot);
  const { orientation, maxPanes, canSwitch } = useSplitLayout();
  const isValid = (slug: string) => bots.some((bot) => bot.slug === slug);
  const panes = resolvePanes({ urlBot, pinnedBot, extraPanes, isValid, maxPanes });
  const onChat = isChatSurface(pathname);
  // The page itself instead of its chat: the conversation list, or a notice
  // that there is no such bot or none to open.
  const routeBot = useSelectedBot();
  const routeState = useBotRouteState(routeBot ?? "");
  const noChat = routeBot ? routeState === "unknown" || routeState === "unavailable" : !urlBot || bots.length === 0;
  const page = onChat && (noChat || /\/threads\/?$/.test(pathname));
  // The URL's bot is on screen even when it can't join a split (an inactive one).
  const shown = !onChat ? [] : panes.length > 1 || noChat ? panes : urlBot ? [urlBot] : [];
  const lead = shown.length > 1 && shown[0] === pinnedBot ? pinnedBot : null;
  const paneKey = shown.join(",");
  // One pane off chat, so entering a chat reads the saved sizes afresh (a drag
  // beside a dashboard page sets the default for two columns).
  const { containerRef, sizes, dragging, dividerProps } = useMultiResize(Math.max(shown.length, 1), orientation);
  return useMemo(
    () => ({ onChat, page, urlBot, panes: paneKey ? paneKey.split(",") : [], lead, orientation, canSwitch, containerRef, sizes, dragging, dividerProps }),
    [onChat, page, urlBot, paneKey, lead, orientation, canSwitch, containerRef, sizes, dragging, dividerProps],
  );
}

export type ChatSplitState = ReturnType<typeof useChatSplitState>;
