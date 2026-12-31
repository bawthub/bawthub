"use client";

import type { FC } from "react";
import { PaneRouteContext } from "@/lib/paneRoute";
import { usePathname } from "@/lib/routing";
import { useAppStore } from "@/lib/useAppStore";
import { useActiveBot } from "../useSelectedBot";
import { ChatUIBody, type ChatUIProps } from "./ChatUIBody";
import { isUrlChatPane } from "./history/usePaneAnchor";
import { usePaneRoute } from "./threads/usePaneRoute";
import { usePrivateThreadGate } from "./threads/usePrivateThreadGate";
import { useSelectedThread } from "./threads/useSelectedThread";

/** Chat pane entry point: the address's conversation, or the pane's own when
 *  the address names another chat (TASK-5004). */
const ChatUI: FC<ChatUIProps> = (props) => {
  const routeBot = useActiveBot() ?? "";
  const bot = props.botId || routeBot;
  const pane = usePaneRoute(bot, isUrlChatPane(usePathname(), bot, routeBot));
  return <PaneRouteContext.Provider value={pane}><GatedChat {...props} bot={bot} /></PaneRouteContext.Provider>;
};

/** The pane body lives in ChatUIBody.tsx. It mounts, and so loads, only once
 *  this tab may show the thread (TASK-4096). */
const GatedChat: FC<ChatUIProps & { bot: string }> = ({ bot, ...props }) => {
  const thread = useSelectedThread();
  const user = useAppStore((s) => s.selectedUser);
  const { gate, retry } = usePrivateThreadGate(bot, user || null, thread);
  if (gate === "open") return <ChatUIBody {...props} />;
  return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center text-body text-white/70">
      {gate === "checking" ? "Loading conversation..." : <>
        Couldn&apos;t open this conversation.
        <button type="button" onClick={retry}
          className="min-h-11 rounded-lg border border-white/10 bg-white/5 px-4 text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
          Try again
        </button>
      </>}
    </div>
  );
};
export default ChatUI;
