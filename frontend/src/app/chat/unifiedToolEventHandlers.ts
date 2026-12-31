import { chatDebug } from "./chatDebug";
import { normalizeToolResultMeta } from "./activity/toolResultApi";
import { normalizeHistoryAttachments } from "./history/normalize";
import { resolveAndCacheTurnMessageId } from "./resolveTurnMessageId";
import { useChatStore } from "./useChatStore";
import { toolRunDurationMs } from "./activity/toolTiming";
import type { ToolActivityCall } from "./activity/agentActivity";
import { dropToolDraft, refillToolDraft, shortArgsChanged, withToolDraft } from "./toolDrafts";
import { useLlmResponseStore } from "./activity/llmResponses";
import type { LlmResponseEvent, ToolEndEvent, ToolExecutingEvent, ToolStartEvent, ToolAwaitResultEvent, ToolWithdrawnEvent } from "./unifiedEventTypes";

export function handleToolAwaitResult(event: ToolAwaitResultEvent): void {
  // Mirror the originating HTTP stream's question into every open tab, but
  // never recreate a picker from an out-of-order event for a terminal turn.
  const store = useChatStore.getState();
  if (!event.bot_id || !event.tool_use_id || store.turnCompletions[`${event.bot_id}:${event.turn_id}`]) return;
  store.setPendingQuestion(event.bot_id, {
    toolUseId: event.tool_use_id,
    toolName: event.tool_name || "AskUserQuestion",
    arguments: event.arguments,
    turnId: event.turn_id ?? null,
    sessionKey: event.session_key ?? null,
    receivedAt: Date.now(),
    liveDeadline: event.live_deadline ?? null,
  });
}

/** Newest bucket first: the call being written belongs to the live turn. */
function findCall(botId: string, callId: string): ToolActivityCall | undefined {
  const buckets = Object.values(useChatStore.getState().getBotState(botId).activityByMessageId);
  for (let i = buckets.length - 1; i >= 0; i--) {
    const call = buckets[i].find((c) => c.callId === callId);
    if (call) return call;
  }
  return undefined;
}

export function handleToolStart(event: ToolStartEvent): void {
  const store = useChatStore.getState();
  const { umId, matched, userMsgCount } = resolveAndCacheTurnMessageId(
    event.bot_id, event.turn_id, event.trigger_message_id,
  );
  // Only a raw turn-id bucket lacks an authoritative message identity. A
  // canonical trigger not on this page may be older or in a different thread;
  // it is recoverable by its own scoped history, never by rekeying to this one.
  if (!matched && userMsgCount > 0 && umId === event.turn_id) {
    const bs = store.getBotState(event.bot_id);
    console.warn("[tool-orphan] tool_start has no message identity — awaiting turn mapping",
      { bot: event.bot_id, tool: event.tool_name, turn: event.turn_id,
        trigger_message_id: event.trigger_message_id, resolved_umId: umId,
        lastStream: bs.lastStreamUserMsgId, activeStream: bs.activeStreamMessageId,
        turnMapped: bs.turnToMessageId[event.turn_id] ?? null });
  }

  // TASK-3670: a pending row's args are the model's draft. Only a newer draft
  // refills the row; once the real start (or history) has the full args, a
  // late or replayed draft never overwrites them.
  const argsSeq = event.pending ? Number(event.args_seq ?? 0) : undefined;
  if (argsSeq !== undefined) {
    const existing = findCall(event.bot_id, event.call_id);
    if (existing) {
      const newest = withToolDraft(existing).argsSeq;
      if (newest == null || argsSeq <= newest) return;
      if (existing.status !== "pending" || !shortArgsChanged(existing.arguments, event.arguments)) {
        refillToolDraft(event.call_id, argsSeq, event.arguments);
        return;
      }
    }
  } else dropToolDraft(event.call_id);

  store.upsertToolCall(event.bot_id, umId, {
    messageId: umId,
    turnId: event.turn_id,
    argsSeq,
    name: event.tool_name,
    arguments: event.arguments,
    callId: event.call_id,
    toolUseId: event.tool_use_id ?? undefined,
    parentToolUseId: event.parent_tool_use_id ?? undefined,
    iteration: event.iteration,
    provider: event.provider ?? undefined,
    status: store.turnCompletions[`${event.bot_id}:${event.turn_id}`] ? "interrupted" : "pending",
    createdAt: new Date(event.ts * 1000).toISOString(),
    textOffset: event.text_offset != null ? Number(event.text_offset) : undefined,
    reasoningOffset: event.reasoning_offset != null ? Number(event.reasoning_offset) : undefined,
    ...(event.exec_tracked ? { execTracked: true } : {}),
    ...(event.response_id ? { responseId: event.response_id } : {}),
  });
}

/** TASK-5024: remove a row whose call was never sent. A started call stays. */
export function handleToolWithdrawn(event: ToolWithdrawnEvent): void {
  if (findCall(event.bot_id, event.call_id)?.argsSeq == null) return;
  useChatStore.getState().removeToolCall(event.bot_id, event.call_id);
  dropToolDraft(event.call_id);
}

/** TASK-2110: merge one live LLM-response record (idempotent under replay). */
export function handleLlmResponse(event: LlmResponseEvent): void {
  useLlmResponseStore.getState().ingest(event.turn_id, [event]);
}

/** TASK-1095: queued → running. First stamp wins; never creates a card. */
export function handleToolExecuting(event: ToolExecutingEvent): void {
  const store = useChatStore.getState();
  const calls = Object.values(store.getBotState(event.bot_id).activityByMessageId).flat();
  const call = (event.tool_use_id && calls.find((c) => c.toolUseId === event.tool_use_id))
    || calls.find((c) => !!event.call_id && c.callId === event.call_id);
  if (!call || call.executingAt) return;
  const executingAt = new Date(event.ts * 1000).toISOString();
  if (call.toolUseId) store.updateToolCallByToolUseId(event.bot_id, call.toolUseId, { executingAt });
  else if (call.callId) store.updateToolCallByCallId(event.bot_id, call.callId, { executingAt });
}

export function handleToolEnd(event: ToolEndEvent): void {
  const store = useChatStore.getState();
  const endAttachments = normalizeHistoryAttachments(event.attachments);
  const attachmentsPatch = endAttachments.length > 0 ? { attachments: endAttachments } : {};
  const resultMeta = normalizeToolResultMeta(event.result_meta);
  const resultMetaPatch = resultMeta ? { resultMeta } : {};

  // The bridge's SDK tool_use_id identifies the logical call. call_id is an
  // app-generated OpenAI compatibility ID and older backend paths could pair it
  // with the wrong sibling when parallel same-name tools completed out of order.
  const trustedCallId = event.call_id;
  if (event.tool_use_id) {
    const bs = store.getBotState(event.bot_id);
    for (const calls of Object.values(bs.activityByMessageId)) {
      const match = calls.find((call) => call.toolUseId === event.tool_use_id);
      if (!match) continue;
      store.updateToolCallByToolUseId(event.bot_id, event.tool_use_id, {
        result: event.result,
        error: event.is_error ?? false,
        status: "completed" as const,
        durationMs: toolRunDurationMs(match, event.ts),
        ...attachmentsPatch,
        ...resultMetaPatch,
      });
      return;
    }

    const callIdOwner = Object.values(bs.activityByMessageId)
      .flat()
      .find((call) => call.callId === event.call_id);
    if (callIdOwner?.toolUseId && callIdOwner.toolUseId !== event.tool_use_id) {
      chatDebug("toolmap", event.bot_id ?? "global", {
        reason: "discarded contradictory tool_end identity",
        callId: event.call_id,
        callIdOwnerToolUseId: callIdOwner.toolUseId,
        eventToolUseId: event.tool_use_id,
        tool: event.tool_name,
        turnId: event.turn_id,
      });
      return;
    }
  }

  if (trustedCallId) {
    const bs = store.getBotState(event.bot_id);

    for (const calls of Object.values(bs.activityByMessageId)) {
      if (calls.some((c) => c.callId === trustedCallId)) {
        store.updateToolCallByCallId(event.bot_id, trustedCallId, {
          result: event.result,
          error: event.is_error ?? false,
          status: "completed" as const,
          durationMs: undefined,
          ...attachmentsPatch,
        ...resultMetaPatch,
        });
        const updated = store.getBotState(event.bot_id);
        for (const uCalls of Object.values(updated.activityByMessageId)) {
          const match = uCalls.find((c) => c.callId === trustedCallId);
          if (match && !match.durationMs) {
            store.updateToolCallByCallId(event.bot_id, trustedCallId, {
              durationMs: toolRunDurationMs(match, event.ts),
            });
          }
        }
        return;
      }
    }
  }

  chatDebug("toolmap", event.bot_id ?? "global", {
    reason: "tool_end had no trusted call_id match — orphan upsert",
    callId: event.call_id ?? null,
    trustedCallId: trustedCallId || null,
    toolUseId: event.tool_use_id ?? null,
    tool: event.tool_name,
    turnId: event.turn_id,
    triggerMsgId: event.trigger_message_id ?? null,
  });
  const { umId } = resolveAndCacheTurnMessageId(
    event.bot_id, event.turn_id, event.trigger_message_id,
  );
  store.upsertToolCall(event.bot_id, umId, {
    messageId: umId,
    turnId: event.turn_id,
    name: event.tool_name,
    callId: trustedCallId || undefined,
    toolUseId: event.tool_use_id ?? undefined,
    parentToolUseId: event.parent_tool_use_id ?? undefined,
    iteration: event.iteration,
    result: event.result,
    error: event.is_error ?? false,
    provider: event.provider ?? undefined,
    status: "completed",
    createdAt: new Date(event.ts * 1000).toISOString(),
    ...attachmentsPatch,
    ...resultMetaPatch,
  });
}
