/**
 * The sends this chat makes on someone else's cue: Send anyway / Retry on a
 * bubble (TASK-2853, TASK-3484) and messages held while the app was down
 * (TASK-3316). Extracted from useSendMessage.ts (TASK-3888).
 */
import { useEffect, useRef } from "react";
import { emojiizeText } from "@/lib/chatUtils";
import { resolvedAuthorOr } from "../messageAuthor";
import { useChatStore } from "../useChatStore";
import {
  AppStillDownError, HeldSenderChangedError, HELD_SEND_NOTICE, registerHeldSender, UNCERTAIN_SEND_NOTICE, type HeldSend,
} from "./appDownHold";
import { registerSendAnyway } from "./sendAnyway";

export function upsertSendNotice(botId: string, id: string, content: string): void {
  useChatStore.getState().upsertMessage(botId, {
    id, role: "assistant", content, localNotice: true, timestamp: new Date().toISOString(),
  });
}

/** TASK-3316: a held message's bubble and its waiting notice. */
export function showHeldSend(entry: HeldSend): void {
  useChatStore.getState().upsertMessage(entry.botId, {
    id: entry.messageId, role: "user", content: emojiizeText(entry.text.trim()),
    author: resolvedAuthorOr("user", entry.userId, null), timestamp: entry.timestamp, uploading: undefined,
    imageDataUrls: entry.images.length ? entry.images.map((image) => image.dataUrl) : undefined,
    attachments: entry.attachments.length ? entry.attachments : undefined,
  });
  upsertSendNotice(entry.botId, `held-${entry.messageId}`, `⏳ ${HELD_SEND_NOTICE}`);
}

type Resend = (text: string, options?: { sendPastFreeze?: boolean; held?: HeldSend }) => Promise<unknown>;

/** `side`: the side chat owns neither, so a Main message is never resent to it. */
export function useResendRegistrations(botId: string, userId: string | null, side: boolean, handleSend: Resend): void {
  const handleSendRef = useRef(handleSend);
  useEffect(() => { handleSendRef.current = handleSend; });
  useEffect(() => {
    if (!botId || side) return undefined;
    // TASK-3484: the third sender is Retry on a failed bubble, an ordinary send.
    return registerSendAnyway(botId, (text) => handleSendRef.current(text, { sendPastFreeze: true }), (text) => handleSendRef.current(text));
  }, [botId, side]);

  // This chat sends its bot's held messages, including ones held before a reload.
  useEffect(() => {
    if (!botId || !userId || side) return undefined;
    return registerHeldSender(botId, {
      userId,
      resend: async (entry) => {
        useChatStore.getState().removeMessage(entry.botId, `held-${entry.messageId}`);
        try {
          await handleSendRef.current(entry.text, { held: entry });
        } catch (error) {
          if (error instanceof AppStillDownError || error instanceof HeldSenderChangedError) showHeldSend(entry);
          throw error;
        }
      },
      showHeld: showHeldSend,
      clearHeld: (entry) => useChatStore.getState().removeMessage(entry.botId, `held-${entry.messageId}`),
      showUncertain: (entry) => upsertSendNotice(entry.botId, `held-${entry.messageId}`,
        `⚠️ ${UNCERTAIN_SEND_NOTICE}\n\n${entry.text}`),
    });
  }, [botId, userId, side]);
}
