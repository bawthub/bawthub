"use client";

import { useCallback, type ReactNode } from "react";
import dynamic from "@/lib/lazyImport";
import type { SurfaceName } from "@/lib/appActionTypes";
import { LoadingPopup } from "@/lib/ui/LoadingPopup";
import { useAppActionStore } from "../appActions/appActionStore";
import { useCloseOnNavigate } from "../appActions/useCloseOnNavigate";

const popup = (label: string) => ({
  preload: true,
  loading: ({ onClose }: { onClose: () => void }) => <LoadingPopup label={label} onClose={onClose} />,
});
const WakeupsPopup = dynamic(() => import("./WakeupsPopup"), popup("wake-ups"));
const ChatVoiceSection = dynamic(() => import("./voice/ChatVoiceSection"), popup("voices"));
const WorkingMemoryDialog = dynamic(() => import("./WorkingMemoryDialog"), popup("working memory"));

/** One app action's popup about a bot, over the chat it was opened from: it goes when that chat does. */
function BotPopup({ surface, children }: {
  surface: SurfaceName;
  children: (bot: string, user: string | null, close: () => void) => ReactNode;
}) {
  const open = useAppActionStore((state) => state.surfaces[surface]);
  const closeSurface = useAppActionStore((state) => state.close);
  const close = useCallback(() => closeSurface(surface), [closeSurface, surface]);
  return open?.botId ? <OnThisPage key={open.openId} onClose={close}>{children(open.botId, open.userId, close)}</OnThisPage> : null;
}
function OnThisPage({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useCloseOnNavigate(onClose);
  return children;
}

/** The popups chat actions open, whether from a command, the Menu, a shortcut or Search. */
export default function ChatActionPopups() {
  return (
    <>
      <BotPopup surface="wakeups">
        {(bot, user, close) => user && <WakeupsPopup botId={bot} user={user} onClose={close} />}
      </BotPopup>
      <BotPopup surface="voice">{(bot, _user, close) => <ChatVoiceSection selectedBot={bot} onClose={close} />}</BotPopup>
      <BotPopup surface="working-memory">
        {(bot, user, close) => <WorkingMemoryDialog selectedBot={bot} selectedUser={user} onClose={close} />}
      </BotPopup>
    </>
  );
}
