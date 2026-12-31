/**
 * The sends this chat makes on someone else's cue: Send anyway / Retry on a
 * bubble (TASK-2853, TASK-3484) and messages held while the app was down
 * (TASK-3316). Extracted from useSendMessage.ts (TASK-3888).
 */
import { useEffect, useRef } from "react";
import { emojiizeText } from "@/lib/chatUtils";
import { BAWTHUB_AUTHOR, resolvedAuthorOr } from "../messageAuthor";
import { useChatStore, type MessageAttachment } from "../useChatStore";
import {
  AppStillDownError, chatPostUnconfirmed, HeldSenderChangedError, HeldSendRefusedError, HeldSendUnconfirmedError, HELD_SEND_NOTICE,
  registerHeldSender, registerHeldStandIn, UNCONFIRMED_SEND_NOTICE, type HeldSend, type HeldSender,
} from "./appDownHold";
import { maintenanceQueuedMessage } from "./maintenanceAck";
import { SteerRequestError } from "./steerRequest";
import { registerSendAnyway, type ResentFiles } from "./sendAnyway";

export function upsertSendNotice(botId: string, id: string, content: string): void {
  useChatStore.getState().upsertMessage(botId, {
    id, role: "assistant", content, author: BAWTHUB_AUTHOR, localNotice: true, timestamp: new Date().toISOString(),
  });
}

/** TASK-3316: a held message's bubble and its waiting notice. */
export function showHeldSend(entry: HeldSend): void {
  // Not in any reply yet: it left the one it was painted into.
  useChatStore.getState().upsertMessage(entry.botId, maintenanceQueuedMessage({
    id: entry.messageId, role: "user", content: emojiizeText(entry.text.trim()),
    author: resolvedAuthorOr("user", entry.userId, null), timestamp: entry.timestamp, uploading: undefined,
    imageDataUrls: entry.images.length ? entry.images.map((image) => image.dataUrl) : undefined,
    attachments: entry.attachments.length ? entry.attachments : undefined,
  }));
  upsertSendNotice(entry.botId, `held-${entry.messageId}`, `⏳ ${entry.inflight ? UNCONFIRMED_SEND_NOTICE : HELD_SEND_NOTICE}`);
}

type Resend = (text: string, options?: {
  attachments?: MessageAttachment[]; resent?: ResentFiles; sendPastFreeze?: boolean; held?: HeldSend; onNotSent?: (reason: string, definite: boolean, error: unknown) => void;
}) => Promise<unknown>;
/** Tells the user a closed chat's message was refused. */
export type HeldRefusal = (entry: HeldSend, error: HeldSendRefusedError) => void;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const waits = (error: unknown) => error instanceof AppStillDownError || error instanceof HeldSenderChangedError || error instanceof HeldSendUnconfirmedError;

/** Send for a closed chat: nothing there can show a failure, so it is thrown. */
async function sendForClosedChat(send: Resend, entry: HeldSend): Promise<void> {
  const failures: HeldSendRefusedError[] = [];
  let unsure = false;
  try {
    await send(entry.text, { held: entry, onNotSent: (reason, definite, error) => {
      unsure = chatPostUnconfirmed(error) || (error instanceof SteerRequestError && error.outcome === "uncertain");
      failures.push(new HeldSendRefusedError(reason, definite));
    } });
  } catch (error) {
    throw waits(error) ? error : new HeldSendRefusedError(message(error), false);
  }
  if (unsure) throw new HeldSendUnconfirmedError();
  if (failures.length) throw failures[0];
}

/**
 * `side`: the side chat owns neither, so a Main message is never resent to it.
 * `onHeldRefused`: this is no open chat but the stand-in for a closed one
 * (TASK-4198); it only sends held messages.
 */
export function useResendRegistrations(botId: string, userId: string | null, side: boolean, handleSend: Resend, onHeldRefused?: HeldRefusal): void {
  const handleSendRef = useRef(handleSend);
  const refusedRef = useRef(onHeldRefused);
  useEffect(() => { handleSendRef.current = handleSend; refusedRef.current = onHeldRefused; });
  const standIn = !!onHeldRefused;
  useEffect(() => {
    if (!botId || side || standIn) return undefined;
    // TASK-3484: the third sender is Retry on a failed bubble, an ordinary send.
    return registerSendAnyway(botId, (text, resent) => handleSendRef.current(text, { resent, sendPastFreeze: true }),
      (text, attachments) => handleSendRef.current(text, { attachments }));
  }, [botId, side, standIn]);

  // This chat sends its bot's held messages, including ones held before a reload.
  useEffect(() => {
    if (!botId || !userId || side) return undefined;
    const sender: HeldSender = {
      userId,
      resend: async (entry) => {
        useChatStore.getState().removeMessage(entry.botId, `held-${entry.messageId}`);
        try {
          await (standIn ? sendForClosedChat(handleSendRef.current, entry) : handleSendRef.current(entry.text, { held: entry }));
        } catch (error) {
          if (waits(error)) showHeldSend(error instanceof HeldSendUnconfirmedError ? { ...entry, inflight: true } : entry);
          else if (!standIn) upsertSendNotice(entry.botId, `error-held-${entry.messageId}`, `❌ Your message wasn't sent. ${message(error)}`);
          throw error;
        }
      },
      showHeld: showHeldSend,
      clearHeld: (entry) => useChatStore.getState().removeMessage(entry.botId, `held-${entry.messageId}`),
    };
    return standIn
      ? registerHeldStandIn(botId, { ...sender, onRefused: (entry, error) => refusedRef.current?.(entry, error) })
      : registerHeldSender(botId, sender);
  }, [botId, userId, side, standIn]);
}
