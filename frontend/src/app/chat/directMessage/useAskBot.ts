"use client";

import { useInjectUserPrefix } from "@/app/chat/chatPreferences";
import { useChatStreamActions } from "@/app/chat/stream/chatStreamActions";
import { sendsInlineAttachments } from "@/app/chat/stream/privateAttachments";
import { useViewerAuthor } from "@/app/chat/useViewerAuthor";
import { STREAMING_VOICE_PREF_KEY } from "@/app/chat/voice/voicePrefs";
import { usePreference } from "@/lib/preferences";
import { useAppStore } from "@/lib/useAppStore";
import { isAgentBot, type BotRecord } from "@/lib/useBots";
import { sendDirectMessage, type SendDirectMessageResult } from "./sendDirectMessage";

/** Sends a bot a message as the viewer, from a button outside its chat. */
export function useAskBot(): (bot: BotRecord, body: string) => Promise<SendDirectMessageResult> {
  const userId = useAppStore((state) => state.selectedUser) || null;
  const viewerAuthor = useViewerAuthor(userId);
  const [injectUserPrefix] = useInjectUserPrefix();
  const [ttsByBot] = usePreference<Record<string, boolean>>(STREAMING_VOICE_PREF_KEY, {});
  const chatStream = useChatStreamActions();
  return (bot, body) => sendDirectMessage({
    recipient: { ...bot, isAgent: isAgentBot(bot), isPrivate: sendsInlineAttachments(bot) },
    body, userId, viewerAuthor, injectUserPrefix, ttsMode: ttsByBot[bot.slug] ?? false, chatStream,
  });
}
