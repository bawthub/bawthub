"use client";

import { useBots } from "@/lib/useBots";
import { useIsWide, useSplitView } from "./useSplitView";
import { supportsWorkspaceSplit } from "./workspaceRoutes";
import { isAvatarRoute, useAvatarChatSidePanes, useAvatarPane, useAvatarSplitWide } from "../avatar/avatarPane";

// TASK-3927: pinning a bot or adding a pane is asking to see it, so chats that
// stepped aside on the avatar page come back.
useSplitView.subscribe((state, prev) => {
  const pinned = !!state.pinnedBot && state.pinnedBot !== prev.pinnedBot;
  const added = state.extraPanes.some((slug) => !prev.extraPanes.includes(slug));
  if ((pinned || added) && useAvatarPane.getState().aside) useAvatarPane.getState().setAside(false);
});

/**
 * The chat pane a workspace route shows beside itself (the Chat menu reads
 * this for its layout): its bot, whether it is the avatar page's own
 * conversation rather than a pin, and whether the split is on screen.
 */
export function useWorkspaceChatPane(pathname: string): { pinnedBot: string | null; avatarOnly: boolean; split: boolean } {
  const avatarRoute = isAvatarRoute(pathname);
  const avatarWide = useAvatarSplitWide();
  // TASK-3272: /avatar splits from a lower width (Fold inner screen).
  const wide = useIsWide() || (avatarRoute && avatarWide);
  const aside = useAvatarPane((state) => state.aside);
  const storedPin = useSplitView((state) => state.pinnedBot);
  const realPinnedBot = avatarRoute && aside ? null : storedPin;
  const { bots } = useBots();
  const realPinExists = !!realPinnedBot && bots.some((bot) => bot.slug === realPinnedBot);
  // With no pin, the avatar page's open conversation takes the chat pane.
  const avatarPaneBot = useAvatarPane((state) => state.bot);
  const avatarOnly = !realPinExists && avatarRoute && !!avatarPaneBot;
  const pinnedBot = avatarOnly ? avatarPaneBot : realPinnedBot;
  const pinnedBotExists = !!pinnedBot && bots.some((bot) => bot.slug === pinnedBot);
  return { pinnedBot, avatarOnly, split: wide && pinnedBotExists && supportsWorkspaceSplit(pathname) };
}

/**
 * TASK-3654: chat panes on the avatar page's chat side, in order: its own
 * conversation (or the pin), then the bot rail's extra panes, as many as fit
 * beside the avatar. Empty off /avatar or below the avatar split width.
 * FloatingBotList reads the same list, so Add/Remove pane matches the screen.
 */
export function useAvatarChatSide(pathname: string): { panes: string[]; maxPanes: number; lead: string | null } {
  const { pinnedBot, split } = useWorkspaceChatPane(pathname);
  const extraPanes = useSplitView((state) => state.extraPanes);
  const { bots } = useBots();
  const maxPanes = useAvatarChatSidePanes();
  const aside = useAvatarPane((state) => state.aside);
  if (!isAvatarRoute(pathname) || maxPanes < 1) return { panes: [], maxPanes: 0, lead: null };
  const lead = split ? pinnedBot : null;
  const out: string[] = [];
  for (const slug of [lead, ...(aside ? [] : extraPanes)]) {
    if (slug && !out.includes(slug) && bots.some((bot) => bot.slug === slug)) out.push(slug);
  }
  return { panes: out.slice(0, maxPanes), maxPanes, lead };
}
