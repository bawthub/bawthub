import type { ToolActivityCall } from "./activity/agentActivity";

/**
 * True for the AskUserQuestion tool, including MCP-namespaced variants
 * (`mcp__<server>__AskUserQuestion`). The single definition of "this call is a
 * question" — asks render as question records, never as generic tool cards.
 */
export function isAskUserQuestionCall(call: { name?: string | null }): boolean {
  return call.name?.split("__").pop() === "AskUserQuestion";
}

/** Prefer SDK/persisted call ids over source-specific `call.key`. Calls without
 * either use their turn, iteration, index and name as a deterministic fallback. */
export function toolReaderKey(call: ToolActivityCall): string {
  return call.toolUseId ?? call.callId ?? `${call.turnId}:${call.iteration}:${call.index}:${call.name}`;
}
