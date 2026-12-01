import { isAgentBot, type BotRecord } from "@/lib/useBots";
import type { ChatStreamContextValue } from "@/app/chat/stream/ChatStreamContext";
import { queueActiveTurnMessage } from "@/app/chat/stream/queueActiveTurnMessage";
import { useChatStore } from "@/app/chat/useChatStore";
import { resolveSteerCaps } from "@/app/chat/stream/steerCaps";
import { useQueuedSteers } from "@/app/chat/turns/queuedSteers";
import type { ChatStreamActions } from "@/app/chat/stream/chatStreamActions";

type TaskDispatchStream = Pick<ChatStreamContextValue, "streams" | "startStream">
  | Pick<ChatStreamActions, "getStreamsForBot" | "startStream">;

/** Task controls use the composer's queued-steer protocol while a bot is busy. */
export async function dispatchTaskMessage(
  chatStream: TaskDispatchStream,
  bots: Pick<BotRecord, "slug" | "agent_backend" | "steer_capabilities">[],
  input: Parameters<ChatStreamContextValue["startStream"]>[0],
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const bot = bots.find((candidate) => candidate.slug === input.botId);
  if (!bot) throw new Error("Bot details are unavailable. Wait for the bot list to load before dispatching.");
  // TASK-1243: an agent bot's active run decides by its own caps, not the
  // bot's current hint; the hint covers only a run that reports none.
  if (isAgentBot(bot)) {
    // Dispatch templates include task context and screenshot URLs. Preserve the
    // entire payload for steering, not merely the short optimistic chat bubble.
    const messages = input.requestMessages?.length ? input.requestMessages : [input.userMessage];
    if (messages.some((message) => typeof message.content !== "string")) {
      throw new Error("Task dispatch requires a text prompt with attachment references.");
    }
    const ids = useChatStore.getState().activeTurnsByBot[input.botId] ?? [];
    // Stable-action consumers (e.g. the global feedback dialog) read at send
    // time, without subscribing to every token of the destination's stream.
    const streams = "streams" in chatStream ? chatStream.streams : Object.fromEntries(
      chatStream.getStreamsForBot(input.botId).map((stream, index) => [String(index), stream]),
    );
    if (await queueActiveTurnMessage({
      botId: input.botId, userId: input.userId, message: input.userMessage,
      requestText: messages.map((message) => message.content).join("\n\n"),
      streams, steerTurnId: ids.length === 1 ? ids[0] : null, fetcher,
      fallbackCaps: resolveSteerCaps(bot.steer_capabilities, bot.agent_backend),
    })) {
      // Lifecycle/turn-end can beat the HTTP acknowledgement. Report the
      // advanced state, not a queued success over an already-uncertain send.
      const receipt = useQueuedSteers.getState().messages[input.userMessage.id];
      if (receipt && ["uncertain", "failed", "cancelled"].includes(receipt.state)) {
        input.onDelivery?.({ ok: false, error: receipt.error || `Task dispatch ${receipt.state}` });
      } else {
        input.onDelivery?.({ ok: true, kind: receipt?.state === "started" ? "admitted" : receipt?.state === "completed" ? "complete" : "queued" });
      }
      return;
    }
  }
  // Only idle/unsupported backends start a stream. Never replace the active
  // message-routing pointers just because a queued task was submitted.
  useChatStore.getState().upsertMessage(input.botId, input.userMessage);
  await chatStream.startStream(input);
}
