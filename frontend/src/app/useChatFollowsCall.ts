import { useEffect, useEffectEvent } from "react";
import { onAppEvent } from "@/lib/appEvents";
import { chatRouteBot } from "@/lib/botRoute";
import { unsafeBotSlug } from "@/lib/botSlug";
import { DESKTOP_AVATAR, desktopChooseBot } from "@/lib/desktopMode";
import { usePathname } from "@/lib/routing";
import { isAvatarRoute, switchPinBesideAvatar } from "./avatar/avatarPane";
import { useNavigateToBot } from "./useNavigateToBot";
import { useVoiceCallControls } from "./voiceCallControls";

/**
 * TASK-4241: when a live call moves to another bot, the chat or avatar on
 * screen moves with it. Any other page stays, and so does a split that already
 * shows the new bot's chat.
 */
export function useChatFollowsCall(): void {
  const pathname = usePathname();
  const navigateToBot = useNavigateToBot();
  const follow = useEffectEvent((bot: string) => {
    if (DESKTOP_AVATAR) {
      desktopChooseBot(bot);
      return;
    }
    const onAvatar = isAvatarRoute(pathname);
    if (!onAvatar && pathname !== "/chat" && !chatRouteBot(pathname)) return;
    if (!onAvatar && useVoiceCallControls.getState().panes.includes(bot)) return;
    if (onAvatar) switchPinBesideAvatar(bot);
    navigateToBot(unsafeBotSlug(bot)); // the server moved the call to it
  });
  useEffect(() => onAppEvent("app:call-moved", ({ botId }) => follow(botId)), []);
}
