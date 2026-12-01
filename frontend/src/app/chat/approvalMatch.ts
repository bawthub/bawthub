"use client";

import { useChatStore } from "./useChatStore";
import type { PendingApproval } from "./useChatStore";
import type { ToolActivityCall } from "./activity/agentActivity";

/**
 * Single source of truth for "which pending approval (if any) owns this tool
 * call" — shared by the inline ApprovalCard render and the auto-expand check so
 * the two can never disagree.
 *
 * The hard rule it enforces: an approval attaches to AT MOST ONE card. The old
 * matcher fell back to "any call whose turnId matches", which painted the SAME
 * pending approval onto EVERY tool card in the turn — including unrelated tools
 * (a Bash `make rebuild-prod` approval showed up on `Read` cards). One real
 * pending request rendered as 7 identical, fully-actionable cards. See
 * chooseApprovalHostCall for the single-assignment logic.
 */
export function approvalRequestIdForCall(
  bucket: Record<string, PendingApproval> | undefined,
  call: ToolActivityCall,
  botId: string,
): string | undefined {
  if (!bucket) return undefined;

  // 1) Exact, inherently-unique match by SDK tool_use id. MCP approval request
  //    IDs are distinct, so search the small pending bucket by its explicit link.
  if (call.toolUseId) {
    const exact = Object.values(bucket).find(
      (approval) => (approval.toolUseId ?? approval.requestId) === call.toolUseId,
    );
    if (exact) return exact.requestId;
  }

  // 2) History-reconstructed cards carry no toolUseId (it isn't persisted), so
  //    fall back to a turn-scoped match — but assign each approval to EXACTLY
  //    ONE host card, never every card in the turn.
  const turnCalls = botId
    ? useChatStore.getState().getBotState(botId).activityByMessageId[call.messageId] ?? [call]
    : [call];
  for (const a of Object.values(bucket)) {
    if (!a.turnId || a.turnId !== call.turnId) continue;
    const host = chooseApprovalHostCall(a, turnCalls);
    if (host && host.key === call.key) return a.requestId;
  }
  return undefined;
}

/**
 * Pick the SINGLE card a pending approval should render on, among the calls of
 * its turn. Never crosses tools (a Bash approval never lands on a Read), prefers
 * an exact tool_use_id, then a command/argument match, then the turn's last
 * matching call (the gated call is the turn's final tool action). Returns
 * undefined when no same-tool card exists — the GlobalApprovalModal popup still
 * surfaces it, so we'd rather render nothing inline than on the wrong tool.
 */
export function chooseApprovalHostCall(
  a: PendingApproval,
  turnCalls: ToolActivityCall[],
): ToolActivityCall | undefined {
  const sameTool = turnCalls.filter(
    (c) => c.turnId === a.turnId && (!a.toolName || c.name === a.toolName),
  );
  if (!sameTool.length) return undefined;

  const exactToolUseId = a.toolUseId ?? a.requestId;
  const exact = sameTool.find((c) => c.toolUseId && c.toolUseId === exactToolUseId);
  if (exact) return exact;

  // Prefer cards whose arguments match the gated call's, when we can tell.
  const byArgs = sameTool.filter((c) => approvalArgsMatch(a, c));
  const pool = byArgs.length ? byArgs : sameTool;

  // The gated call ends the turn, so it's the last matching action.
  return pool.reduce((best, c) => ((c.index ?? 0) >= (best.index ?? 0) ? c : best));
}

function approvalArgsMatch(a: PendingApproval, call: ToolActivityCall): boolean {
  if (a.arguments == null || call.arguments == null) return false;
  try {
    return JSON.stringify(a.arguments) === JSON.stringify(call.arguments);
  } catch {
    return false;
  }
}
