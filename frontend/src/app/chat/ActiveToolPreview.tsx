import React, { useContext } from "react";
import { ToolResultWrapContext } from "./toolResultWrapContext";
import { isWritingArgs, type ToolActivityCall } from "./activity/agentActivity";
import { asRecord, shellCommandText, str, toolDescriptor } from "./toolMeta";
import { normalizeToolName } from "./toolPresentation";
import HighlightedCode from "./HighlightedCode";
import { ToolResponse } from "./toolResults/ToolRequestResponse";
import { ToolBodyFooter } from "./toolResults/ToolResultParts";
import { MONO, OPEN_TEXT_MAX_H, PaneLabel, WrapPre, commandOverflowClass, commandWhitespaceClass, wrapWhitespaceClass } from "./toolBodies/ToolBodyLayout";
import { useReasoningTailFollow } from "./reasoning/useReasoningTailFollow";
import { useToolFullView } from "./toolFullView";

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
 * running does not change size when it switches to that. `fill` shows as many
 * lines as Med's clamp holds, for a card folded at that height.
 */
export function ToolDraftPreview({ call, fill = false }: { call: ToolActivityCall; fill?: boolean }) {
  const shell = normalizeToolName(call.name) === "Bash";
  const wrap = useContext(ToolResultWrapContext);
  return (
    <div data-tool-draft-preview className="tool-pane min-w-0 bg-slate-950/60 px-1 py-0.5">
      <div className={`flex ${fill ? "max-h-[155px]" : "max-h-[6em]"} flex-col justify-end overflow-y-hidden ${shell ? `${commandOverflowClass(wrap)} scrollbar-hide` : "overflow-x-hidden"} text-tool leading-[1.5]`}>
        <pre className={`m-0 shrink-0 [&>code]:!inline [&>code]:!overflow-visible ${shell ? commandWhitespaceClass(wrap) : wrapWhitespaceClass(true)} text-white/75 ${MONO}`}>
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
 * back at the end. The formatted body takes over when the writing ends, or when
 * a card that opened itself folds. Clicking the text of such a card keeps it open.
 * On a phone a vertical drag past its ends moves the chat: containing it would
 * trap the drag on a pane that only scrolls sideways.
 */
export function ToolDraftPane({ call, fullscreen = false, onKeepOpen }: {
  call: ToolActivityCall; fullscreen?: boolean; onKeepOpen?: () => void;
}) {
  const shell = normalizeToolName(call.name) === "Bash";
  const wrap = useContext(ToolResultWrapContext);
  const text = activeToolInput(call);
  const { scrollRef, contentRef, onScroll } = useReasoningTailFollow(true, text);
  return (
    <div data-tool-draft-pane className="tool-pane min-w-0 bg-slate-950/60 py-0.5">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onClick={onKeepOpen}
        className={`scrollbar-thin overflow-auto overscroll-x-contain md:overscroll-y-contain px-1 text-tool leading-[1.5] ${fullscreen ? "max-h-[calc(100dvh-9rem)]" : OPEN_TEXT_MAX_H}`}
      >
        <div ref={contentRef}>
          <pre className={`m-0 [&>code]:!inline [&>code]:!overflow-visible ${shell ? commandWhitespaceClass(wrap) : wrapWhitespaceClass(wrap)} text-white/75 ${MONO}`}>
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
  const wrap = useContext(ToolResultWrapContext);
  const full = useToolFullView();
  const shell = call.name === "Bash" || call.name === "shell";
  const input = shell ? activeToolInput(call) : "";
  // TASK-2094: a running shell card is its command block. The header already
  // carries the status and timer, and Request/Raw only repeat the command, so
  // nothing else renders until output arrives.
  const commandOnly = shell && !!input;
  const output = commandOnly && call.result != null ? str(call.result) : "";

  return (
    <div data-active-tool-preview className="tool-pane min-w-0 space-y-0.5 bg-slate-950/60 px-1 py-0.5">
      {shell && input ? (
        <pre className={`m-0 [&>code]:!inline [&>code]:!overflow-visible text-tool leading-[1.5] text-white/75 font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace] ${commandWhitespaceClass(wrap)} ${expanded ? `${commandOverflowClass(wrap)} ${full ? "" : `${OPEN_TEXT_MAX_H} overflow-y-auto`} scrollbar-thin` : wrap ? "line-clamp-4" : "max-h-[6em] overflow-x-auto overflow-y-hidden overscroll-x-contain scrollbar-hide md:line-clamp-4 md:max-h-none"}`}>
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
          <ToolBodyFooter args={call.arguments} requestShown={!!(shell && input)} result={call.result} expanded={expanded} />
        </>
      )}
    </div>
  );
}
