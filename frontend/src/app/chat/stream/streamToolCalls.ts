import { upsertStreamingToolCall } from "../activity/agentActivity";
import { isAskUserQuestionCall } from "../toolIdentity";
import type { ActiveStream } from "./streamTypes";

export interface ToolCallDelta {
  index: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
  /** Authoritative char offset from the server (TASK-367). */
  text_offset?: number;
}

function parsedArguments(raw: string | undefined): unknown {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return raw; }
}

/** Add the tool calls of one chunk to the activity shown under the user's message. */
export function withToolCalls(
  stream: ActiveStream,
  calls: readonly ToolCallDelta[],
  offsetOf: (serverOffset: number | undefined) => number,
): ActiveStream {
  const messageId = stream.userMessageId;
  let next = stream.pendingActivity[messageId] || [];
  let nextIndex = next.reduce((max, call) => Math.max(max, call.index), -1) + 1;
  for (const call of calls) {
    const existing = call.id ? next.find((known) => known.callId === call.id) : undefined;
    next = upsertStreamingToolCall(next, {
      messageId,
      index: existing?.index ?? nextIndex++,
      iteration: 1,
      name: call.function?.name || "tool",
      arguments: parsedArguments(call.function?.arguments),
      status: "pending",
      callId: call.id,
      textOffset: offsetOf(call.text_offset),
    });
  }
  return { ...stream, pendingActivity: { ...stream.pendingActivity, [messageId]: next } };
}

/**
 * Stamp the SDK tool_use id and backend turn id onto this stream's question
 * card, from the await chunk. The card otherwise only gets its toolUseId from
 * the unified `tool_start` event, which can lag or be missed; without it the
 * inline picker can't pair the card to its pending row and shows only after a
 * reload. The tool_call delta rides the same stream, so the card exists by now.
 */
export function withAwaitedQuestion(stream: ActiveStream, toolUseId: string, turnId: string | null): ActiveStream {
  const calls = stream.pendingActivity[stream.userMessageId];
  if (!calls?.some((call) => isAskUserQuestionCall(call) && call.toolUseId !== toolUseId)) return stream;
  return {
    ...stream,
    pendingActivity: {
      ...stream.pendingActivity,
      [stream.userMessageId]: calls.map((call) => isAskUserQuestionCall(call) && call.toolUseId !== toolUseId
        ? { ...call, toolUseId, turnId: turnId ?? call.turnId } : call),
    },
  };
}
