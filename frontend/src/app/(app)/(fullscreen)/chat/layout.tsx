import ChatSplitLayout from "@/app/chat/ChatSplitLayout";
import { useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useActiveBot } from "@/app/useSelectedBot";
import { ChatRecoveryContext } from "@/lib/RecoverySurface";

/**
 * Chat layout — fullscreen height. No top padding here: the scroll
 * container fills from y=0 so messages can scroll under the translucent
 * nav. Initial top spacing for the first message is provided inside
 * ChatUI via `--app-content-top-inset` on the inner content wrapper.
 * Right-panel offset is handled by ChatUI's message area so the
 * scrollbar and input bar stay flush with the viewport edge.
 *
 * The chat surface lives HERE (layout) rather than in [bot]/page.tsx so it
 * persists across /chat/[bot] navigations. The page only renders
 * BotFromRoute (a null component that syncs the route param into the
 * Zustand store). This prevents the entire chat tree — SSE connection,
 * scroll position, Zustand subscriptions — from being torn down and
 * rebuilt on every bot switch.
 *
 * ChatSplitLayout renders the primary <ChatUI/> unchanged in single-column
 * mode, and adds a resizable second bot pane on wide screens (TASK-155).
 */
export default function ChatLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const navigate = useNavigate();
  const activeBot = useActiveBot();
  const returnToChat = useCallback(() => {
    if (activeBot) navigate(`/chat/${encodeURIComponent(activeBot)}`, { replace: true });
  }, [activeBot, navigate]);
  const recovery = useMemo(() => activeBot ? { returnToChat } : null, [activeBot, returnToChat]);
  return (
    <div className="relative h-full min-h-0">
      <ChatRecoveryContext.Provider value={recovery}>
        {children}
      </ChatRecoveryContext.Provider>
      <ChatSplitLayout />
    </div>
  );
}
