"use client";

import { useCallback, useSyncExternalStore } from "react";
import { notify } from "@/lib/notifications/notify";
import { useAppStore } from "@/lib/useAppStore";
import { isAgentBot, useBotBySlug, type BotRecord } from "@/lib/useBots";
import { useInjectUserPrefix } from "../chatPreferences";
import { useImageAttachments } from "../useImageAttachments";
import { useChatVoicePrefs } from "../voice/useChatVoicePrefs";
import { heldBotsKey, watchHeldSends } from "./appDownHold";
import { useChatStream } from "./ChatStreamContext";
import { resolveSteerCaps } from "./steerCaps";
import type { HeldRefusal } from "./useResendRegistrations";
import { useSendMessage } from "./useSendMessage";

const noop = () => {};

/**
 * TASK-4198: sends messages held while the server was down from whatever page
 * is open, through the same send path as the chat. A bot whose chat is open
 * sends its own (see appDownHold.ts).
 */
export default function HeldSendHost() {
  const userId = useAppStore((s) => s.selectedUser);
  const key = useSyncExternalStore(watchHeldSends, () => heldBotsKey(userId));
  if (!userId) return null;
  return (JSON.parse(key) as string[]).map((botId) => <HeldBot key={`${userId}:${botId}`} botId={botId} userId={userId} />);
}

/** How a message is sent depends on the bot, so wait until it is known. */
function HeldBot({ botId, userId }: { botId: string; userId: string }) {
  const { bot } = useBotBySlug(botId);
  return bot ? <HeldBotSender bot={bot} userId={userId} /> : null;
}

function HeldBotSender({ bot, userId }: { bot: BotRecord; userId: string }) {
  const chatStream = useChatStream();
  const imageAttach = useImageAttachments(bot.slug, { allowFiles: true });
  const [injectUserPrefix] = useInjectUserPrefix();
  const { enabled: ttsMode } = useChatVoicePrefs(bot.slug);
  const onHeldRefused = useCallback<HeldRefusal>((entry, error) => {
    console.error("[ChatUI] held send refused", error);
    notify.warning(error.definite
      ? `Your message to ${bot.name} wasn't sent. Open the chat to try again.`
      : `Your message to ${bot.name} may not have been sent. Open the chat to check and try again.`, {
      source: "chat", dedupeKey: `held-refused:${bot.slug}`, durationMs: null,
      action: { label: "Open chat", href: `/chat/${encodeURIComponent(bot.slug)}${entry.sessionId ? `/${encodeURIComponent(entry.sessionId)}` : ""}` },
    });
  }, [bot.name, bot.slug]);
  useSendMessage({
    selectedBot: bot.slug, selectedUser: userId, isAgentBot: isAgentBot(bot),
    canSteer: true, steerFallbackCaps: resolveSteerCaps(bot.steer_capabilities, bot.agent_backend),
    injectUserPrefix, ttsMode, isTouchDevice: true, imageAttach, chatStream,
    setInputValue: noop, setIsLoading: noop, onHeldRefused,
  });
  return null;
}
