"use client";

import { useContext } from "react";
import { useAppStore } from "@/lib/useAppStore";
import { isAgentBot, useBots } from "@/lib/useBots";
import { useChatPaneBot } from "./chatPaneBot";
import { makeMessageId } from "./makeMessageId";
import { resolvedAuthorOr } from "./messageAuthor";
import { ChatStreamActionsContext } from "./stream/chatStreamActions";
import { useViewerAuthor } from "./useViewerAuthor";

/**
 * Sends a short message as the viewer to the bot whose chat a tool card sits
 * in, so a press on the card lets the bot continue. Null where there is no
 * chat to send to. The shared stream context shows a send error itself.
 * `afterTurn` waits for a turn of its own instead of joining the running one.
 */
export function useSendFromCard({ afterTurn = false }: { afterTurn?: boolean } = {}): ((content: string) => Promise<unknown>) | null {
  const botId = useChatPaneBot();
  const userId = useAppStore((state) => state.selectedUser) || null;
  const viewerAuthor = useViewerAuthor(userId);
  const { bots } = useBots();
  const chatStream = useContext(ChatStreamActionsContext);
  if (!chatStream || !botId || !userId) return null;
  return async (content) => chatStream.startStream({
    botId,
    userId,
    userMessage: {
      id: makeMessageId(),
      role: "user",
      content,
      author: resolvedAuthorOr("user", userId, viewerAuthor),
      timestamp: new Date().toISOString(),
    },
    assistantAuthor: resolvedAuthorOr("bot", botId, null),
    isAgentBot: isAgentBot(bots.find((bot) => bot.slug === botId)),
    ...(afterTurn ? { afterTurn } : {}),
  });
}
