"use client";

import { useMemo } from "react";
import type { Message } from "../messageTypes";
import { liveMessageSession, useMessageSessions } from "../threads/messageSessions";
import { useSideChats } from "./sideChatStore";
import { sideSessionsOf, sideTimeline, type SideTimeline } from "./sideTimeline";

/** Which side chat each row belongs to (null = Main), and where its start and end rows go. */
export function useSideTimeline(
  messages: readonly Message[],
  botId: string,
  userId: string | null,
  page: { hasOlder: boolean; hasNewer: boolean; inThread: boolean },
): SideTimeline & { sessions: (string | null)[] } {
  const liveSessions = useMessageSessions((store) => store.byKey);
  const known = useSideChats((state) => state.sessions);
  const sideMessages = useSideChats((state) => state.sideMessages);
  const open = useSideChats((state) => {
    const bot = state.byBot[botId];
    return bot?.userId === userId ? bot?.side?.session_id : undefined;
  });
  const { hasOlder, hasNewer, inThread } = page;
  return useMemo(() => {
    const sessions = sideSessionsOf(
      messages,
      { sessions: known, sideMessages },
      (message) => liveMessageSession(liveSessions, botId, message.id),
      open,
    );
    const sides = Object.values(known).filter((side) => side.bot_id === botId && side.user_id === userId);
    return { sessions, ...sideTimeline(messages, sessions, sides, { hasOlder, hasNewer, inThread }) };
  }, [messages, botId, userId, liveSessions, known, sideMessages, open, hasOlder, hasNewer, inThread]);
}
