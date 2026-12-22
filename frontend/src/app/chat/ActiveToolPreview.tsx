import React, { useContext } from "react";
import { ToolResultWrapContext } from "./toolResultWrapContext";
import { isWritingArgs, type ToolActivityCall } from "./activity/agentActivity";
import { asRecord, shellCommandText, str, toolDescriptor } from "./toolMeta";
import { normalizeToolName } from "./toolPresentation";
import HighlightedCode from "./HighlightedCode";
import { ToolResponse } from "./toolResults/ToolRequestResponse";
import { ToolBodyFooter } from "./toolResults/ToolResultParts";
import { MONO, OPEN_TEXT_MAX_H, PaneLabel, WrapPre, wrapWhitespaceClass } from "./toolBodies/ToolBodyLayout";
import { useReasoningTailFollow } from "./reasoning/useReasoningTailFollow";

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

/**
 * The newest four lines of a call's arguments while the model writes them, for
 * any tool. Same height as the clamped command below, so a card that goes on
 * running does not change size when it switches to that.
 */
export function ToolDraftPreview({ call }: { call: ToolActivityCall }) {
  const shell = normalizeToolName(call.name) === "Bash";
  return (
    <div data-tool-draft-preview className="tool-pane min-w-0 bg-slate-950/60 px-1 py-0.5">
      <div className="flex max-h-[6em] flex-col justify-end overflow-hidden text-tool leading-[1.5]">
        <pre className={`m-0 shrink-0 [&>code]:!inline [&>code]:!overflow-visible whitespace-pre-wrap [overflow-wrap:anywhere] text-white/75 ${MONO}`}>
          {shell && <span aria-hidden="true" className="select-none text-cyan-400">$ </span>}
          <HighlightedCode code={activeToolInput(call)} drafting />
        </pre>
      </div>
    </div>
  );
}

/**
 * The same text in an opened card: much more of it, in a pane that scrolls. It
 * follows the newest line until the reader scrolls up, and again once they are
 * back at the end. The formatted body takes over when the writing ends.
 */
export function ToolDraftPane({ call, fullscreen = false }: { call: ToolActivityCall; fullscreen?: boolean }) {
  const shell = normalizeToolName(call.name) === "Bash";
  const wrap = useContext(ToolResultWrapContext) || shell; // Commands always wrap.
  const text = activeToolInput(call);
  const { scrollRef, contentRef, onScroll } = useReasoningTailFollow(true, text);
  return (
    <div data-tool-draft-pane className="tool-pane min-w-0 bg-slate-950/60 py-0.5">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className={`scrollbar-thin overflow-auto overscroll-contain px-1 text-tool leading-[1.5] ${fullscreen ? "max-h-[calc(100dvh-9rem)]" : OPEN_TEXT_MAX_H}`}
      >
        <div ref={contentRef}>
          <pre className={`m-0 [&>code]:!inline [&>code]:!overflow-visible ${wrapWhitespaceClass(wrap)} text-white/75 ${MONO}`}>
            {shell && <span aria-hidden="true" className="select-none text-cyan-400">$ </span>}
            <HighlightedCode code={text} drafting />
          </pre>
        </div>
      </div>
    </div>
  );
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
        <pre className={`m-0 [&>code]:!inline [&>code]:!overflow-visible text-tool leading-[1.5] text-white/75 font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace] ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre overflow-x-auto"} ${expanded ? `${OPEN_TEXT_MAX_H} overflow-y-auto scrollbar-thin` : wrap ? "line-clamp-4" : "max-h-[6em] overflow-y-hidden"}`}>
          {shell && <span aria-hidden="true" className="select-none text-cyan-400">$ </span>}
          {shell ? <HighlightedCode code={input} language="bash" drafting={isWritingArgs(call)} /> : input}
        </pre>
      ) : null}
      {commandOnly ? (output ? (
        <section className="min-w-0 space-y-0.5" data-tool-response="1">
          <PaneLabel title="Output" />
          <WrapPre className={`px-2 py-0.5 text-tool leading-[1.5] text-white/80 scrollbar-hide ${MONO}`}
            style={expanded ? undefined : { maxHeight: "12rem" }}>
            <HighlightedCode code={output} autoDetect />
          </WrapPre>
        </section>
      ) : null) : (
        <>
          <ToolResponse call={call} />
          <ToolBodyFooter args={call.arguments} result={call.result} expanded={expanded} />
        </>
      )}
    </div>
  );
}
