import { apiErrorFrom, readJson } from "@/lib/apiClient";
import { normalizeHistoryAttachments } from "./history/normalize";
import type { MessageAttachment } from "./messageTypes";
import { useQueuedSteers } from "./turns/queuedSteers";

export type TakeBackOutcome = "cancelled" | "started" | "uncertain";

/** The whole message as the server had it, with what another window added
 * (TASK-4901). Undefined when the server doesn't have its words. */
export interface TakenBack { text: string; attachments: MessageAttachment[] }

export function parseTakenBack(body: { user_text?: unknown; user_attachments?: unknown }): TakenBack | undefined {
  return typeof body.user_text === "string"
    ? { text: body.user_text, attachments: normalizeHistoryAttachments(body.user_attachments) } : undefined;
}

/** Withdraw one message waiting in a running turn, and settle its row by the server's answer. */
export async function cancelQueuedSteer(
  { messageId, turnId, botId, userId }: { messageId: string; turnId: string; botId: string; userId: string },
): Promise<{ outcome: TakeBackOutcome; taken?: TakenBack }> {
  const settle = (state: "cancelled" | "started") =>
    useQueuedSteers.getState().lifecycle({ message_id: messageId, bot_id: botId, user_id: userId, state });
  useQueuedSteers.getState().cancelling(messageId);
  try {
    const response = await fetch("/api/chat/steer/cancel", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnId, messageId, botId, userId }),
    });
    const body = await readJson<{ ok?: boolean; detail?: string; user_text?: unknown; user_attachments?: unknown }>(response);
    if (body.ok !== true) throw apiErrorFrom(body, response.status);
    settle("cancelled");
    return { outcome: "cancelled", taken: parseTakenBack(body) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (detail.includes("steer_already_started")) {
      settle("started");
      return { outcome: "started" };
    }
    // Its turn may be over by now, which the server can't cancel in; the live updates already said the bot read it.
    const state = useQueuedSteers.getState().messages[messageId]?.state;
    if (state === "started" || state === "completed") return { outcome: "started" };
    useQueuedSteers.getState().fail(messageId, detail);
    return { outcome: "uncertain" };
  }
}
