/** Same-turn recovery through the shared steer path; never abort or resend. */
import { makeMessageId } from "../makeMessageId";
import type { MessageAuthor } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { useChatStore } from "../useChatStore";
import type { ChatStreamContextValue } from "../stream/ChatStreamContext";
import { queueActiveTurnMessage } from "../stream/queueActiveTurnMessage";
import { SteerRequestError, type SteerFailureOutcome } from "../stream/steerRequest";
import { useQueuedSteers, type QueuedSteer } from "./queuedSteers";

export const RESUME_INSTRUCTION =
  "Continue the unfinished task from the existing session and completed tool results. Do not restart the task or repeat operations whose outcome is uncertain; check their state first.";

export type ResumeResult =
  | { outcome: "submitted" | "pending" }
  | { outcome: SteerFailureOutcome; detail: string };

/** Shared store is also the lock: survives popup remounts and split panes. */
export function recoveryForTurn(messages: Record<string, QueuedSteer>, botId: string, turnId: string, since: number) {
  return Object.values(messages).find((entry) => entry.botId === botId && entry.turnId === turnId &&
    entry.recoverySince !== undefined &&
    // An uncertain interrupt must not be reissued, even after phase changes.
    (entry.state === "uncertain" || entry.state === "sending" || entry.recoverySince === since));
}

export interface ResumeTurnDeps {
  botId: string;
  userId: string;
  turnId: string;
  since: number;
  instruction?: string;
  author?: MessageAuthor;
  streams: ChatStreamContextValue["streams"];
  steer?: typeof queueActiveTurnMessage;
  now?: () => Date;
  /** Re-check after async lookup, immediately before sending the interrupt. */
  canResume?: () => boolean;
}

export async function resumeStalledTurn({
  botId, userId, turnId, since, instruction = RESUME_INSTRUCTION,
  author, streams, steer = queueActiveTurnMessage, now = () => new Date(), canResume,
}: ResumeTurnDeps): Promise<ResumeResult> {
  const prior = recoveryForTurn(useQueuedSteers.getState().messages, botId, turnId, since);
  if (prior) {
    if (prior.state === "uncertain") return { outcome: "uncertain", detail: prior.error || "Delivery is still uncertain" };
    return { outcome: prior.state === "sending" ? "pending" : "submitted" };
  }
  if (!instruction.trim()) return { outcome: "rejected", detail: "Enter a continuation instruction" };
  const message: Message & { id: string } = {
    id: makeMessageId(), role: "user", content: instruction.trim(), author, timestamp: now().toISOString(),
  };
  useQueuedSteers.getState().begin(message.id, { botId, userId, turnId, priority: "now", recoverySince: since });
  try {
    const submitted = await steer({
      botId, userId, message, streams, recoverySince: since,
      steerTurnId: turnId, targetTurnId: turnId, priority: "now",
      beforeDeliver: () => {
        if (canResume && !canResume()) throw new SteerRequestError(null, "Turn is no longer stalled; interrupt not sent", "lookup");
      },
    });
    if (!submitted) throw new SteerRequestError(null, "No same-turn receipt received");
    return { outcome: "submitted" };
  } catch (error) {
    const known = error instanceof SteerRequestError;
    const outcome: SteerFailureOutcome = known ? error.outcome : "uncertain";
    const detail = known ? error.detail : error instanceof Error ? error.message : String(error);
    if (outcome === "uncertain") useQueuedSteers.getState().fail(message.id, detail);
    else {
      useQueuedSteers.getState().remove(message.id);
      useChatStore.getState().removeMessage(botId, message.id);
    }
    return { outcome, detail };
  }
}
