import React, { useContext } from "react";
import { ToolResultWrapContext } from "./toolResultWrapContext";
import type { ToolActivityCall } from "./activity/agentActivity";
import { asRecord, shellCommandText, str, toolDescriptor } from "./toolMeta";
import { normalizeToolName } from "./toolPresentation";
import HighlightedCode from "./HighlightedCode";
import ToolCopyButton from "./ToolCopyButton";
import { ToolResponse } from "./toolResults/ToolRequestResponse";
import { ToolBodyFooter } from "./toolResults/ToolResultParts";
import { MONO, PaneLabel, WrapPre } from "./toolBodies/ToolBodyLayout";

function activeToolInput(call: ToolActivityCall): string {
  const args = asRecord(call.arguments);
  if (normalizeToolName(call.name) === "Bash") return shellCommandText(args);
  const description = toolDescriptor(call);
  return args
    ? Object.entries(args)
      .filter(([key, value]) => value != null && !(key === "description" && value === description))
      .map(([key, value]) => `${key}: ${str(value)}`).join("\n")
    : str(call.arguments);
}

/** Lives in the header so copying never costs a column of content width. */
export function ActiveToolCopy({ call }: { call: ToolActivityCall }) {
  const input = activeToolInput(call);
  return input ? <ToolCopyButton text={input} className="shrink-0 rounded p-0.5 text-white/40 transition-colors hover:bg-white/10 hover:text-white/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300" /> : null;
}

/** Input-first layout: no empty output pane, duplicate status or panel labels. */
export default function ActiveToolPreview({ call, expanded = false }: {
  call: ToolActivityCall;
  expanded?: boolean;
}) {
  const outputWrap = useContext(ToolResultWrapContext);
  const shell = call.name === "Bash" || call.name === "shell";
  const wrap = shell || outputWrap; // Commands remain readable regardless of output wrapping.
  const input = shell ? activeToolInput(call) : "";
  // TASK-2094: a running shell card is its command block. The header already
  // carries the status and timer, and Request/Raw only repeat the command, so
  // nothing else renders until output arrives.
  const commandOnly = shell && !!input;
  const output = commandOnly && call.result != null ? str(call.result) : "";

  return (
    <div data-active-tool-preview className="tool-pane min-w-0 space-y-0.5 bg-slate-950/60 px-1 py-0.5">
      {shell && input ? (
        <pre className={`m-0 [&>code]:!inline [&>code]:!overflow-visible text-tool leading-[1.5] text-white/75 font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace] ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre overflow-x-auto"} ${expanded ? "" : wrap ? "line-clamp-4" : "max-h-[6em] overflow-y-hidden"}`}>
          {shell && <span aria-hidden="true" className="select-none text-cyan-400">$ </span>}
          {shell ? <HighlightedCode code={input} language="bash" /> : input}
        </pre>
      ) : null}
      {commandOnly ? (output ? (
        <section className="min-w-0 space-y-0.5" data-tool-response="1">
          <PaneLabel title="Output" copyText={output} />
          <WrapPre className={`px-2 py-0.5 text-tool leading-[1.5] text-white/80 scrollbar-hide ${MONO}`}
            style={expanded ? undefined : { maxHeight: "12rem" }}>
            <HighlightedCode code={output} autoDetect />
          </WrapPre>
        </section>
      ) : null) : (
        <>
          <ToolResponse call={call} />
          <ToolBodyFooter args={call.arguments} result={call.result} expanded={expanded} copy={false} />
        </>
      )}
    </div>
  );
}
