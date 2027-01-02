import { useChatStore, type PendingApproval } from "./useChatStore";
import { pinTurnAnchor, resolveAndCacheTurnMessageId } from "./resolveTurnMessageId";

/** Text/reasoning streamed onto a steer bucket before the approval pinned the
 * turn belongs to the canonical reply; carry it over so the commit is whole. */
function adoptStrandedPartial(botId: string, from: string | undefined, to: string): void {
  if (!from || from === to) return;
  const store = useChatStore.getState();
  const bot = store.getBotState(botId);
  const text = bot.partialResponseByUserMsgId[from];
  const reasoning = bot.partialReasoningByUserMsgId[from];
  if (!text && !reasoning) return;
  if (text && !bot.partialResponseByUserMsgId[to]) store.mergePartialResponse(botId, to, 0, text);
  if (reasoning && !bot.partialReasoningByUserMsgId[to]) store.mergePartialReasoning(botId, to, 0, reasoning);
  store.clearPartialResponse(botId, from);
}

export interface ApprovalApiRow {
  id: string;
  bot_id?: string;
  user_id?: string;
  trigger_message_id?: string | null;
  tool_use_id?: string | null;
  turn_id?: string | null;
  tool_name?: string | null;
  tool_arguments?: unknown;
  effect?: unknown;
  subject?: string | null;
  label?: string | null;
  policy_id?: string | null;
  severity?: string | null;
  prompt?: string | null;
  status?: string | null;
  created_at?: string | null;
}

/** A pending request needs a transcript host, not just modal state. The approval
 * record's trigger is authoritative even if a steer moved live tool events to
 * an interrupt message that the transcript subsequently hides inside the turn. */
export function ensureApprovalHost(
  botId: string,
  approval: PendingApproval,
  triggerMessageId?: string | null,
): void {
  if (!approval.turnId) return;
  const store = useChatStore.getState();
  const activity = store.getBotState(botId).activityByMessageId;
  const toolUseId = approval.toolUseId ?? approval.requestId;
  const existing = Object.entries(activity).flatMap(([bucket, calls]) =>
    calls.filter(c => c.turnId === approval.turnId &&
      (c.toolUseId === toolUseId || c.approvalRequestId === approval.requestId))
      .map(call => ({ bucket, call })),
  );
  // Hydration without a trigger must not adopt another conversation's stream.
  const previous = store.getBotState(botId).turnToMessageId[approval.turnId];
  const anchor = triggerMessageId || existing[0]?.bucket || previous || approval.turnId;
  if (triggerMessageId) {
    pinTurnAnchor(approval.turnId, triggerMessageId);
    adoptStrandedPartial(botId, previous, triggerMessageId);
  }
  const { umId } = resolveAndCacheTurnMessageId(botId, approval.turnId, anchor);
  if (existing.length) {
    const needsMove = existing.some(({ bucket, call }) => bucket !== umId || call.messageId !== umId);
    if (!needsMove) return;
    const next = { ...activity };
    for (const { bucket, call } of existing) {
      next[bucket] = next[bucket].filter(c => c !== call);
      if (!next[bucket].length) delete next[bucket];
    }
    next[umId] = [...(next[umId] ?? []), ...existing.map(({ call }) => ({ ...call, messageId: umId }))];
    store.setActivity(botId, next);
    return;
  }
  store.upsertToolCall(botId, umId, {
    messageId: umId, turnId: approval.turnId, name: approval.toolName || "tool",
    arguments: approval.arguments, toolUseId, callId: toolUseId,
    status: "pending", createdAt: new Date(approval.receivedAt).toISOString(),
    // Synthetic hosts have no preceding text. A missing offset makes buildParts
    // omit a tool-only host entirely when it is the turn's only activity.
    textOffset: 0,
  });
}

function pendingFromRow(row: ApprovalApiRow): PendingApproval {
  return {
    requestId: row.id, toolUseId: row.tool_use_id ?? row.id,
    toolName: row.tool_name || "", arguments: row.tool_arguments, effect: row.effect,
    subject: row.subject ?? "", label: row.label ?? "", prompt: row.prompt ?? "",
    severity: row.severity ?? "medium", policyId: row.policy_id ?? null,
    turnId: row.turn_id ?? null, triggerMessageId: row.trigger_message_id ?? null,
    receivedAt: row.created_at ? Date.parse(row.created_at) || Date.now() : Date.now(),
  };
}

/** One waiting row read on its own: adds its card and leaves the bot's others. */
export function addApprovalRow(botId: string, row: ApprovalApiRow): void {
  const approval = pendingFromRow(row);
  useChatStore.getState().setPendingApproval(botId, approval);
  ensureApprovalHost(botId, approval, row.trigger_message_id);
}

/** Cold-start counterpart of the SSE handler. No popup or notification effects. */
export function hydrateApprovalRows(botId: string, rows: ApprovalApiRow[]): void {
  const valid = rows.filter(r => r.id && r.status === "pending" && (!r.bot_id || r.bot_id === botId));
  const pending = valid.map(pendingFromRow);
  useChatStore.getState().resetPendingApprovals(botId, pending);
  pending.forEach((approval, index) => ensureApprovalHost(botId, approval, valid[index].trigger_message_id));
}
