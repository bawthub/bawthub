/** Small formatting helpers for a group of tool calls (the activity row's
 *  duration badge, stable ordering identity and copy-to-clipboard payload). */
import type { ToolActivityCall } from "./activity/agentActivity";

/** Compact duration as [value, unit]: `[ "420", "ms" ]` or `[ "3", "s" ]`. */
export function formatDuration(ms: number | undefined): [string, string] | null {
  if (ms == null) return null;
  if (ms < 1000) return [`${Math.round(ms)}`, "ms"];
  return [`${Math.round(ms / 1000)}`, "s"];
}

export function stableCallIdentity(call: ToolActivityCall): string {
  if (call.callId) return `call:${call.callId}`;
  return `slot:${call.messageId}:${call.iteration}:${call.index}:${call.name}`;
}

export function formatToolGroupForClipboard(calls: ToolActivityCall[]): string {
  const payload = calls.map((call) => ({
    name: call.name,
    status: call.status,
    durationMs: call.durationMs ?? null,
    callId: call.callId ?? null,
    arguments: call.arguments ?? null,
    result: call.result ?? null,
  }));
  return JSON.stringify(payload, null, 2);
}
