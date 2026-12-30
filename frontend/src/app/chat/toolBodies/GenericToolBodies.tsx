"use client";
import { toolCallFailed, type ToolActivityCall } from "../activity/agentActivity";
import { useSensedToolResult } from "../toolResults/useSensedToolResult";
import { omitRedundantPrompt } from "../toolResultValue";
import GenericToolResultBody from "../GenericToolResultBody";
import { ToolResponse } from "../toolResults/ToolRequestResponse";
import { ToolBodyFooter } from "../toolResults/ToolResultParts";
import { BLOCK_BG } from "./ToolBodyLayout";
import { ReadableFieldsResult } from "../toolResults/ReadableFields";
import { isMcpStyleToolName } from "../toolPresentation";
import { errorText } from "../toolResults/parse";
import { TEXT } from "../toolResults/ResultBodyParts";

export function GenericClaudeBody({ call, expanded = false }: { call: ToolActivityCall; expanded?: boolean }) {
  const sensedResult = useSensedToolResult(call);
  const responseValue = sensedResult.kind === "json" && isMcpStyleToolName(call.name)
    ? omitRedundantPrompt(sensedResult.value, call.arguments)
    : sensedResult.kind === "json" ? sensedResult.value : null;
  const result = responseValue === null ? sensedResult.text
    : (JSON.stringify(responseValue, null, 2) ?? String(responseValue ?? ""));
  const hasResult = call.result != null || (result !== "" && result !== "null");
  // TASK-3260/TASK-3551: every density reads as labelled fields; the exact
  // JSON stays under Raw. A tool without its own renderer never opens raw.
  const readable = sensedResult.kind === "json"
    && responseValue !== null && typeof responseValue === "object";
  const reason = !readable && toolCallFailed(call) ? errorText(call.result) : null;
  // TASK-2057: the response owns the full width at every breakpoint. The raw
  // Request follows it (visual and DOM/focus order) in the shared footer.
  return (
    <div className="min-w-0 space-y-0.5">
      <div className={`min-w-0 rounded-md border border-white/[0.06] ${BLOCK_BG} px-1 py-0.5`}>
        <ToolResponse call={call}>
          {reason ? <p className={TEXT}>{reason}</p>
            : hasResult && readable ? <ReadableFieldsResult value={responseValue} expanded={expanded} />
            : hasResult ? <GenericToolResultBody value={responseValue} text={result}
            structured={sensedResult.kind === "json"} expanded={expanded} wide={false} /> : undefined}
        </ToolResponse>
      </div>
      <ToolBodyFooter args={call.arguments} result={sensedResult.raw} expanded={expanded} />
    </div>
  );
}
