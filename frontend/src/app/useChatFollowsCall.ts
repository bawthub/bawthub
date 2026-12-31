import { useEffect, useEffectEvent } from "react";
import { onAppEvent } from "@/lib/appEvents";
import { chatRouteBot } from "@/lib/botRoute";
import { unsafeBotSlug } from "@/lib/botSlug";
import { DESKTOP_AVATAR, desktopChooseBot } from "@/lib/desktopMode";
import { usePathname } from "@/lib/routing";
import { isAvatarRoute, switchPinBesideAvatar } from "./avatar/avatarPane";
import { takePickedBot } from "./avatar/overlayBotPick";
import { useSplitView } from "./chat/useSplitView";
import { pinHasPane } from "./chat/workspaceChatPane";
import { useNavigateToBot } from "./useNavigateToBot";
import { useVoiceCallControls } from "./voiceCallControls";

/**
 * TASK-4241: when a live call moves to another bot, the chat or avatar on
 * screen moves with it. So does a pinned chat of the bot that had the call,
 * beside any page, and that page stays (TASK-4755). A pin of any other bot
 * stays, and so does a split that already shows the new bot's chat. A bot picked
 * by hand on the avatar page takes the pin beside it too (TASK-4991).
 */
export function useChatFollowsCall(): void {
  const pathname = usePathname();
  const navigateToBot = useNavigateToBot();
  const follow = useEffectEvent((bot: string, from: string | null) => {
    if (DESKTOP_AVATAR) {
      desktopChooseBot(bot);
      return;
    }
    const onAvatar = isAvatarRoute(pathname);
    const pickedByHand = takePickedBot(bot);
    if (!onAvatar && useVoiceCallControls.getState().panes.includes(bot)) return;
    const { pinnedBot, setPinnedBot } = useSplitView.getState();
    const pinMoves = !!from && pinnedBot === from && pinHasPane(pathname);
    if (pinMoves) setPinnedBot(bot);
    else if (onAvatar && pickedByHand) switchPinBesideAvatar(bot);
    if (!onAvatar) {
      const pageBot = chatRouteBot(pathname);
      if (pathname !== "/chat" && !pageBot) return;
      if (pinMoves && pageBot && pageBot !== from) return; // another bot's chat beside the pin
    }
    navigateToBot(unsafeBotSlug(bot)); // the server moved the call to it
  });
  useEffect(() => onAppEvent("app:call-moved", ({ botId, from }) => follow(botId, from)), []);
}
