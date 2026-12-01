// Non-component helpers extracted from AgentActivityRow.tsx.
//
// WHY THIS FILE EXISTS: React Fast Refresh can only hot-swap a module whose
// exports are ALL React components. AgentActivityRow.tsx used to also export
// this plain function, which made the whole module ineligible — every edit in
// its refresh boundary (MessageList, AssistantTurn, this row) fell back to a
// FULL PAGE RELOAD (the dev "flash"). Keeping non-component exports here lets
// AgentActivityRow.tsx export only its component, restoring surgical HMR.

import { resolveToolStatus, type ToolActivityCall } from "./activity/agentActivity";
import { sourceTimestampToIso } from "./activity/toolTiming";

export interface RawToolCallItem {
  index?: number;
  iteration?: number;
  name?: string;
  arguments?: unknown;
  result?: unknown;
  status?: "pending" | "completed" | string;
  call_id?: string;
  /** Canonical per-call source timing from tool_call_records. */
  started_at?: number | string;
  exec_started_at?: number | string | null;
  exec_tracked?: boolean;
  duration_ms?: number;
}

export function normalizeRawToolCalls(input: {
  turnId: string;
  messageId: string;
  createdAt?: string;
  turnEndedAt?: string | null;
  model?: string;
  calls: unknown[];
}): ToolActivityCall[] {
  const normalized: ToolActivityCall[] = [];
  for (const [idx, raw] of input.calls.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const call = raw as RawToolCallItem;
    const name = String(call.name || "tool");
    const iteration = Number(call.iteration ?? 1);
    const index = Number(call.index ?? idx);
    normalized.push({
      key: `${input.turnId}:${input.messageId}:${iteration}:${index}:${name}:${call.call_id || idx}`,
      turnId: input.turnId,
      messageId: input.messageId,
      createdAt: sourceTimestampToIso(call.started_at) ?? input.createdAt ?? "",
      model: input.model,
      index,
      iteration,
      name,
      arguments: call.arguments ?? null,
      result: call.result ?? null,
      status: resolveToolStatus(call.status, call.result, input.turnEndedAt),
      callId: call.call_id,
      durationMs: call.duration_ms,
      executingAt: sourceTimestampToIso(call.exec_started_at) ?? undefined,
      execTracked: call.exec_tracked === true,
    });
  }
  return normalized;
}
