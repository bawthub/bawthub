"use client";
import { type ToolActivityCall } from "../activity/agentActivity";
import { useSensedToolResult } from "../toolResults/useSensedToolResult";
import { omitRedundantPrompt } from "../toolResultValue";
import GenericToolResultBody from "../GenericToolResultBody";
import { ToolResponse, ToolResponseLabel } from "../toolResults/ToolRequestResponse";
import { ToolBodyFooter } from "../toolResults/ToolResultParts";
import { BLOCK_BG } from "./ToolBodyLayout";
import { ReadableFieldsResult } from "../toolResults/ReadableFields";
import { isMcpStyleToolName } from "../toolPresentation";

export function GenericClaudeBody({ call, expanded = false }: { call: ToolActivityCall; expanded?: boolean }) {
  const sensedResult = useSensedToolResult(call);
  const responseValue = sensedResult.kind === "json" && isMcpStyleToolName(call.name)
    ? omitRedundantPrompt(sensedResult.value, call.arguments)
    : sensedResult.kind === "json" ? sensedResult.value : null;
  const result = responseValue === null ? sensedResult.text
    : (JSON.stringify(responseValue, null, 2) ?? String(responseValue ?? ""));
  const hasResult = call.result != null || (result !== "" && result !== "null");
  // TASK-3260: Medium and Min previews read as labelled fields; Full keeps the tree.
  const readable = !expanded && sensedResult.kind === "json"
    && responseValue !== null && typeof responseValue === "object";
  const jsonHeader = expanded && hasResult && sensedResult.kind === "json"
    && responseValue !== null && typeof responseValue === "object";
  // TASK-2057: the response owns the full width at every breakpoint. The raw
  // Request follows it (visual and DOM/focus order) in the shared footer.
  return (
    <div className="min-w-0 space-y-0.5">
      <div className={`min-w-0 rounded-md border border-white/[0.06] ${BLOCK_BG} px-1 py-0.5`}>
        <ToolResponse call={call} label={!jsonHeader}>
          {hasResult && readable ? <ReadableFieldsResult value={responseValue} />
            : hasResult ? <GenericToolResultBody value={responseValue} text={result}
            header={jsonHeader ? <ToolResponseLabel call={call} /> : undefined}
            structured={sensedResult.kind === "json"} expanded={expanded} wide={false} /> : undefined}
        </ToolResponse>
      </div>
      <ToolBodyFooter args={call.arguments} result={sensedResult.raw} expanded={expanded} />
    </div>
  );
}
