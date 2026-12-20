"use client";

import { useBots } from "@/lib/useBots";
import { useIsWide, useSplitView } from "./useSplitView";
import { supportsWorkspaceSplit } from "./workspaceRoutes";
import { isAvatarRoute, useAvatarPane, useAvatarSplitWide } from "../avatar/avatarPane";

/**
 * The chat pane a workspace route shows beside itself (TASK-3595 reads this
 * for the Chat menu's checks): its bot, whether it is the avatar page's own
 * conversation rather than a pin, and whether the split is on screen.
 */
export function useWorkspaceChatPane(pathname: string): { pinnedBot: string | null; avatarOnly: boolean; split: boolean } {
  const avatarRoute = isAvatarRoute(pathname);
  const avatarWide = useAvatarSplitWide();
  // TASK-3272: /avatar splits from a lower width (Fold inner screen).
  const wide = useIsWide() || (avatarRoute && avatarWide);
  const realPinnedBot = useSplitView((state) => state.pinnedBot);
  const { bots } = useBots();
  const realPinExists = !!realPinnedBot && bots.some((bot) => bot.slug === realPinnedBot);
  // With no pin, the avatar page's open conversation takes the chat pane.
  const avatarPaneBot = useAvatarPane((state) => state.bot);
  const avatarOnly = !realPinExists && avatarRoute && !!avatarPaneBot;
  const pinnedBot = avatarOnly ? avatarPaneBot : realPinnedBot;
  const pinnedBotExists = !!pinnedBot && bots.some((bot) => bot.slug === pinnedBot);
  return { pinnedBot, avatarOnly, split: wide && pinnedBotExists && supportsWorkspaceSplit(pathname) };
}
