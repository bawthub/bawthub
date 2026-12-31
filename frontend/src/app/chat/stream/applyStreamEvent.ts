import { emitAppEvent } from "@/lib/appEvents";
import { chatDebug } from "../chatDebug";
import { absorbJoined } from "../turns/joinedMessages";
import { useChatStore } from "../useChatStore";
import { handleSessionResumed } from "../threads/sessionResumptionEvents";
import { publishLiveTurnUsage } from "../usage/liveTurnUsage";
import { parseTurnUsageEvent } from "../usage/turnUsageEvent";
import { notifyOrdinaryQueueReceipt } from "./notifyOrdinaryQueueReceipt";
import { parseOrdinaryQueueReceipt, releaseQueuedRequestPointers } from "./ordinaryQueueReceipt";
import type { ReplyAccumulator } from "./replyAccumulator";
import { inStreamRefusal } from "./streamFailure";
import { failRun, type StreamRun } from "./streamRun";
import { withAwaitedQuestion, withToolCalls, type ToolCallDelta } from "./streamToolCalls";

/** `ended`: stop reading, this response has no more for us. `terminal`: the
 *  model finished its reply (more events may still follow). */
export type StreamEventResult = "ended" | "terminal" | "continue";

// Events are read straight off the wire; each branch checks the fields it uses.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type WireEvent = any;

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

/**
 * The message was queued behind a running turn. No model response belongs to
 * this request: the queued turn announces its own turn_start and turn_complete
 * on the app stream under the original ids.
 */
function applyQueued(run: StreamRun, event: WireEvent): void {
  try {
    const receipt = parseOrdinaryQueueReceipt(event);
    const joined = !!receipt?.joined_message_id && receipt.joined_message_id === run.userMessageId;
    if (!receipt || (!joined && (receipt.user_message_id !== run.userMessageId ||
        receipt.assistant_message_id !== run.assistantMessageId))) {
      throw new Error("Ordinary turn acknowledgement identity mismatch");
    }
    releaseQueuedRequestPointers(run.botId, { ...receipt, user_message_id: run.userMessageId });
    // TASK-4901: it is part of the waiting message now; the receipt is that one's.
    if (joined) absorbJoined(run.botId, receipt.user_message_id, [run.userMessageId], { content: receipt.joined_text });
    notifyOrdinaryQueueReceipt(run.botId, receipt);
    run.remove();
    emitAppEvent("app:chat-queued", { botId: run.botId, userMessageId: run.userMessageId, deliveryId: receipt.delivery_id ?? null });
    run.settle({ ok: true, kind: "queued", ...(joined ? { joined } : {}) });
    run.finish({ ok: true, kind: "queued" });
  } catch (error) {
    failRun(run, error instanceof Error ? error.message : String(error));
  }
}

/**
 * AskUserQuestion: the SDK holds a bounded live wait, then defers. Keep the
 * bridge deadline with the prompt; the answer endpoint decides whether this
 * stream resumes or the client must send a continuation turn.
 */
function applyAwaitResult(run: StreamRun, event: WireEvent): void {
  const toolUseId = text(event.tool_use_id);
  if (!toolUseId) return;
  const botId = text(event.bot_id) || run.botId;
  const turnId = text(event.turn_id);
  useChatStore.getState().setPendingQuestion(botId, {
    toolUseId,
    toolName: text(event.tool_name) ?? "AskUserQuestion",
    arguments: event.arguments,
    turnId,
    sessionKey: text(event.session_key),
    receivedAt: Date.now(),
    liveDeadline: text(event.live_deadline),
  });
  chatDebug("tool", run.key, { toolUseId, botId });
  run.update((prev) => withAwaitedQuestion(prev, toolUseId, turnId));
}

function applyWarning(run: StreamRun, event: WireEvent): void {
  // llm-bawt sends `warnings: string[]` (e.g. "stream_interrupted: <backend
  // error>"); older shapes used a single `message` string. Accept both.
  const warnings: string[] = Array.isArray(event.warnings)
    ? event.warnings.map(String)
    : [text(event.message) ?? JSON.stringify(event)];
  for (const warning of warnings) chatDebug("warn", run.key, warning);
  run.update((prev) => ({ ...prev, warnings: [...prev.warnings, ...warnings] }));
}

function applyChoice(run: StreamRun, reply: ReplyAccumulator, choice: WireEvent): StreamEventResult {
  const { delta, finish_reason: finishReason } = choice;
  const callsTools = finishReason === "tool_calls" || finishReason === "function_call";
  if (callsTools) reply.endThought();
  if (delta?.tool_calls) {
    const calls = delta.tool_calls as ToolCallDelta[];
    chatDebug("tool", run.key, calls.map((call) => ({ idx: call.index, name: call.function?.name, id: call.id })));
    reply.noteToolCalls(calls);
    run.update((prev) => withToolCalls(prev, calls, (offset) => reply.toolOffset(offset)));
  }
  if (delta?.content) reply.addContent(delta.content);
  // Backends emit `reasoning_content` (preferred) or `reasoning`.
  const reasoning: string = delta?.reasoning_content ?? delta?.reasoning ?? "";
  if (reasoning) reply.addReasoning(reasoning);
  return finishReason && !callsTools ? "terminal" : "continue";
}

/** Apply one event of a chat response to its stream. */
export function applyStreamEvent(run: StreamRun, reply: ReplyAccumulator, event: WireEvent): StreamEventResult {
  const kind = event?.object;
  if (kind === "chat.completion.queued" || kind === "chat.completion.in_flight") {
    applyQueued(run, event);
    return "ended";
  }
  const refused = kind === "service.warning" && !reply.content && Array.isArray(event.warnings)
    ? inStreamRefusal(event.warnings.map(String), run.refuseOnGate) : null;
  if (refused) {
    failRun(run, refused.message);
    run.onRefused?.(refused);
    return "ended";
  }

  run.settle({ ok: true, kind: "admitted" });
  // A real body event proves admission when turn_start on the separate app
  // stream did not arrive first.
  if (run.isAgentBot) run.promote();

  switch (kind) {
    case "tool.await_result":
      applyAwaitResult(run, event);
      return "continue";
    case "chat.completion.session_resumed":
      handleSessionResumed(event, { botId: run.botId, userMessageId: run.userMessageId });
      return "continue";
    case "chat.completion.usage": {
      const usage = parseTurnUsageEvent(event, run.botId, run.userMessageId);
      if (usage) publishLiveTurnUsage(usage);
      return "continue";
    }
    case "service.warning":
      applyWarning(run, event);
      return "continue";
  }
  const choice = event.choices?.[0];
  return choice ? applyChoice(run, reply, choice) : "continue";
}
