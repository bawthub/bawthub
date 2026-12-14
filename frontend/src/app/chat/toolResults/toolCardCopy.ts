/**
 * TASK-3199: the one text a tool card's header copy button puts on the
 * clipboard: tool, server, start time, duration, status, full request and
 * full response, ready to paste into a question.
 */

import type { ToolActivityCall } from "../activity/agentActivity";
import { toolCallFailed } from "../activity/agentActivity";
import { isToolQueued, toolRunStartIso } from "../activity/toolTiming";
import { displayToolName, toolNamespaceDescriptor } from "../toolPresentation";
import { requestText } from "./requestSummary";
import { responseCopyText } from "./ToolRequestResponse";

/** Date and time with seconds and the time zone, e.g. "Dec 13, 2026, 3:01:13 PM EST". */
export function toolCopyTime(iso: string | undefined, locale?: string, timeZone?: string): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "unknown";
  return new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "long", timeZone });
}

function durationText(call: ToolActivityCall): string {
  if (isToolQueued(call)) return "queued";
  if (call.status === "pending") return "still running";
  const ms = call.durationMs;
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "unknown";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

function statusText(call: ToolActivityCall): string {
  if (call.status === "pending") return isToolQueued(call) ? "queued" : "running";
  if (call.status === "interrupted") return "interrupted";
  return toolCallFailed(call) ? "failed" : "completed";
}

/**
 * `response` overrides the recorded result, so a caller that fetched a cut
 * result's complete text copies all of it.
 */
export function toolCardCopyText(
  call: ToolActivityCall,
  { response, locale, timeZone }: { response?: string; locale?: string; timeZone?: string } = {},
): string {
  const name = displayToolName(call.name);
  const server = toolNamespaceDescriptor(call.name);
  const body = response ?? responseCopyText(call);
  const lines = [
    `Tool: ${name}${name !== call.name ? ` (${call.name})` : ""}`,
    ...(server ? [`Server: ${server}`] : []),
    `Time: ${toolCopyTime(toolRunStartIso(call), locale, timeZone)}`,
    `Duration: ${durationText(call)}`,
    `Status: ${statusText(call)}`,
    "",
    "Request:",
    call.arguments == null ? "(no arguments)" : requestText(call.arguments),
    "",
    "Response:",
    body === "" ? (call.status === "pending" ? "(no response yet)" : "(no response recorded)") : body,
  ];
  return lines.join("\n");
}
