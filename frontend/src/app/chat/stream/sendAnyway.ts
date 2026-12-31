/**
 * "Send anyway" on a freeze refusal (TASK-2853).
 *
 * A system freeze refuses the user's chat message. Confirming Send anyway
 * resends that one message with `send_past_freeze`, which llm-bawt admits past
 * the freeze and records against the gate; every bot's own work stays frozen.
 *
 * The chat pane that owns a bot's composer registers its sender here, so a
 * toast raised from the stream sync or the steer path can resend without
 * holding a reference to the composer.
 */
import type { NotificationAction } from "@/lib/notifications/useNotificationStore";
import type { GateRefusal } from "@/lib/systemGate";
import type { MessageAttachment } from "../messageTypes";
import type { SentFiles } from "./unsentWords";

/** The files a refused message goes out again with (TASK-5051). */
export interface ResentFiles { attachments: MessageAttachment[]; sent?: SentFiles }

export type SendAnywaySender = (text: string, files: ResentFiles) => unknown;

/** Sends a failed message again, with the files it had. */
export type RetrySender = (text: string, attachments?: MessageAttachment[]) => unknown;

const senders = new Map<string, SendAnywaySender>();
/** TASK-3484: ordinary senders for Retry on a failed bubble. */
const retrySenders = new Map<string, RetrySender>();

/** Registers the bot's sender (and, optionally, its ordinary Retry sender);
 * returns the unregister function. */
export function registerSendAnyway(botId: string, send: SendAnywaySender, retry?: RetrySender): () => void {
  senders.set(botId, send);
  if (retry) retrySenders.set(botId, retry);
  return () => {
    if (senders.get(botId) === send) senders.delete(botId);
    if (retry && retrySenders.get(botId) === retry) retrySenders.delete(botId);
  };
}

/** The bot's ordinary sender, or undefined when no composer for it is mounted. */
export function retrySender(botId: string): RetrySender | undefined {
  return retrySenders.get(botId);
}

/**
 * The action that resends `text` and `files`, or undefined when no composer for the bot is
 * mounted. Under a freeze it is Send anyway, past the freeze. Under a hold it
 * is Send when it lifts: an ordinary send, which waits as a held delivery with
 * its own Cancel and Send now. `beforeSend` clears what the refusal left
 * behind (the unsent bubble, a draft).
 */
export function sendAnywayAction(
  botId: string, text: string, refusal: GateRefusal, beforeSend?: () => void, files: ResentFiles = { attachments: [] },
): NotificationAction | undefined {
  if ((!text.trim() && !files.attachments.length) || !senders.has(botId)) return undefined;
  return {
    label: refusal.code === "system_frozen" ? "Send anyway" : "Send when it lifts",
    onClick: () => {
      const send = senders.get(botId);
      if (!send) return;
      beforeSend?.();
      void send(text, files);
    },
  };
}
