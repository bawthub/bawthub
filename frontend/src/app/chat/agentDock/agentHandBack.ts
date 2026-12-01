import type { ToolActivityCall } from "../activity/agentActivity";
import { toolResultNeedsInspector } from "../activity/toolResultApi";
import { senseToolResult } from "../toolResultValue";

/**
 * The text a sub-agent handed back to its parent — the single parser for every
 * surface that shows an Agent/Workflow response (inline report card, inspector
 * modal). Claude Code delivers the result as a content-block array whose text
 * is wrapped in a harness frame:
 *
 *   <tools-used-before-summary>…</tools-used-before-summary> (optional)
 *   [Harness note, not part of the agent's report: WebFetch …] (optional)
 *   [Subagent hand-back] …provenance notice… The report follows:
 *     <report, every line indented two spaces>
 *   agentId: … (use SendMessage …)
 *   <usage>subagent_tokens: …</usage>
 *
 * Strip the frame for display only. Do not change the recorded result or
 * the provenance the parent agent sees. Unframed results pass through.
 */
const TOOLS_USED = /^<tools-used-before-summary>[^<]*<\/tools-used-before-summary>\s*/;
const WEBFETCH_NOTE = /^\[Harness note, not part of the agent's report: WebFetch [^\]]*\]\s*/;
const HAND_BACK_PREFIX = "[Subagent hand-back]";
const REPORT_MARKER = "The report follows:";

export function agentReportFromText(raw: string): string {
  const text = raw.replace(/\r\n/g, "\n").trim();
  const framed = text.replace(TOOLS_USED, "").replace(WEBFETCH_NOTE, "");
  if (!framed.startsWith(HAND_BACK_PREFIX)) return text;
  const marker = framed.indexOf(REPORT_MARKER, HAND_BACK_PREFIX.length);
  if (marker === -1) return text;

  // The first report line can be on the same line as the marker. The remaining
  // lines are indented; a column-zero line starts the trailer, not the report.
  const [inline, ...lines] = framed.slice(marker + REPORT_MARKER.length).split("\n");
  const report: string[] = inline.trim() ? [inline.trimStart()] : [];
  for (const line of lines) {
    if (line.length > 0 && !/^\s/.test(line)) break;
    report.push(line.startsWith("  ") ? line.slice(2) : line.trimStart());
  }
  return report.join("\n").trim();
}

export interface AgentReport {
  /** Clean report text ("" when the agent returned nothing). */
  text: string;
  /** The stored result is a bounded preview; the full report must be fetched. */
  truncated: boolean;
}

export function agentReport(call: Pick<ToolActivityCall, "result" | "resultMeta">): AgentReport {
  const truncated = toolResultNeedsInspector(call.resultMeta);
  if (call.result == null) return { text: "", truncated };
  return {
    text: agentReportFromText(senseToolResult(call.result, call.resultMeta).text),
    truncated,
  };
}
