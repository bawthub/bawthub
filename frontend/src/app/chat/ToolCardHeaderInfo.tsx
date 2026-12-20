"use client";

/**
 * TASK-2085: the informational part of a tool card's header row, shared by
 * the inline card (collapsed, expanded, minimal) and the fullscreen modal so
 * the header reads the same in every state. Only the action icons and the
 * chevron/close control around it differ.
 */

import React from "react";
import { Lock } from "lucide-react";
import { type ToolActivityCall } from "./activity/agentActivity";
import { formatResultTokens, RESULT_TOKEN_TONE_CLASSES } from "./activity/toolResultApi";
import { toolDescriptor, toolDetail } from "./toolMeta";
import { getToolMeta } from "./toolRegistry";
import { isMcpStyleToolName, normalizeToolName, toolNamespaceDescriptor } from "./toolPresentation";
import { isStoredReviewHeader, useStoredReviewHeader } from "./toolResults/useStoredReviewHeader";
import { PathDetail } from "@/app/_components/PathDetail";
import { MiddleEllipsis } from "@/app/_components/MiddleEllipsis";
import { MONO } from "./toolBodies/ToolBodyLayout";
import { ToolCallElapsed, ToolCallTimestamp } from "./ToolCallHeaderStatus";
import { appliedFileSummary, DiffStatChips } from "./toolBodies/appliedFileSummary";

/** `preferResult`: a completed receipt's result summary stays inline (one row,
 * truncated like every card) and takes the namespace descriptor's room on a
 * narrow card. */
type HeaderSummaryProps = { call: ToolActivityCall; preferResult?: boolean };

/** Pre-approved marker, descriptor and one-line detail (or applied-file summary). */
export function ToolCardHeaderSummary(props: HeaderSummaryProps) {
  return isStoredReviewHeader(props.call)
    ? <StoredReviewHeaderSummary key={props.call.resultMeta?.recordId} {...props} />
    : <HeaderSummary {...props} />;
}

/** TASK-2907: on a narrow card (below 32rem) an applied file's full path gets
 * its own muted line under the header, folders truncating from the left so
 * the filename always shows. Render inside a `@container/tool-card`. */
export function ToolCardPathLine({ call, className = "" }: { call: ToolActivityCall; className?: string }) {
  const fileSummary = React.useMemo(() => appliedFileSummary(call), [call]);
  if (!fileSummary) return null;
  return (
    <div data-tool-path-line="1" className={`flex min-w-0 @[32rem]/tool-card:hidden ${className}`}>
      <PathDetail path={fileSummary.filePath} directoryTail
        className={`min-w-0 text-tool-header text-white/55 ${MONO}`} />
    </div>
  );
}

function StoredReviewHeaderSummary(props: HeaderSummaryProps) {
  const result = useStoredReviewHeader(props.call);
  return <HeaderSummary {...props} {...result} />;
}

function HeaderSummary({ call, preferResult = false, resultDetail, summaryRef }: HeaderSummaryProps & {
  resultDetail?: string;
  summaryRef?: React.Ref<HTMLSpanElement>;
}) {
  const meta = getToolMeta(call.name);
  const command = resultDetail ?? toolDetail(call);
  // TASK-2614: a bare snake_case tool (a chat bot's tool_search, Codex's bare
  // MCP names) has no namespace, so its descriptor falls back to the same
  // argument summary the detail starts with. Show those arguments once.
  const rawDescriptor = resultDetail === undefined ? toolDescriptor(call) : toolNamespaceDescriptor(call.name);
  // TASK-3605: an MCP server name is provider detail; when the call has a
  // subject or outcome, that gets the room and the server moves to the tooltip.
  const namespaceOnly = isMcpStyleToolName(call.name) && rawDescriptor === toolNamespaceDescriptor(call.name);
  const descriptor = (rawDescriptor && command.startsWith(rawDescriptor)) || (namespaceOnly && command) ? "" : rawDescriptor;
  // TASK-2840: a described shell call shows its description, then the command
  // filling the rest of the row (TASK-2094 had dropped the command here).
  const shellDescribed = normalizeToolName(call.name) === "Bash" && !!descriptor && !!command;
  const detail = command;
  const descriptorTitle = shellDescribed ? `${descriptor}\n$ ${command}` : descriptor;
  // File paths keep filename priority. Shell commands retain both ends, so a
  // long working directory cannot hide the distinguishing command suffix.
  const detailIsPath = !!detail && !!meta.pathDetail;
  const detailIsCommand = normalizeToolName(call.name) === "Bash";
  // TASK-2051: applied Edit/MultiEdit/Write name the file and ±counts here.
  const fileSummary = React.useMemo(() => appliedFileSummary(call), [call]);
  return (
    <>
      {/* TASK-305: this re-attempt ran under the user's prior authorization. */}
      {call.preapproved && (
        <span
          className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider text-amber-200/95"
          title="Pre-approved: this command ran with your prior authorization."
        >
          <Lock className="h-2.5 w-2.5" />
          Approved
        </span>
      )}
      {fileSummary ? (
        // TASK-2907: the full path, directory truncating before the filename;
        // the counts never shrink. Below 32rem the row has no room for it, so
        // ToolCardPathLine shows it on its own line under the header instead.
        // The wrapper does the hiding: PathDetail's own inline-flex would beat
        // a `hidden` passed in its className.
        <span data-tool-file-summary="1" className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          <span data-tool-inline-path="1" className="hidden min-w-0 @[32rem]/tool-card:flex">
            <PathDetail path={fileSummary.filePath}
              className={`min-w-0 text-tool-header text-white/85 ${MONO}`} />
          </span>
          <span className="flex shrink-0 items-center gap-1">
            <DiffStatChips added={fileSummary.added} removed={fileSummary.removed} />
          </span>
        </span>
      ) : (descriptor || detail) ? (
        // TASK-3605: below 32rem the summary takes its own full-width line under
        // the status, tool and controls instead of shrinking to "Insuff…".
        <span ref={summaryRef} data-tool-header-summary="1" title={namespaceOnly && command ? rawDescriptor : undefined}
          className="order-last flex min-w-0 flex-1 basis-full items-baseline gap-1.5 overflow-hidden pl-1 @[32rem]/tool-card:order-none @[32rem]/tool-card:basis-auto @[32rem]/tool-card:pl-0">
          {descriptor && (
            <span title={descriptorTitle} className={`truncate text-tool-header italic text-white/65 ${detail ? "max-w-[45%] shrink-0" : "min-w-0 flex-1"} ${preferResult && detail ? "hidden @[32rem]/tool-card:inline" : ""}`}>
              {descriptor}
            </span>
          )}
          {detail && (
            detailIsPath ? (
              <PathDetail path={detail} className={`min-w-0 flex-1 text-tool-header text-white/70 ${MONO}`} />
            ) : detailIsCommand ? (
              <MiddleEllipsis text={detail} className={`flex-1 text-tool-header text-white/70 ${MONO}`} />
            ) : (
              <span title={detail} className={`min-w-0 flex-1 truncate text-tool-header text-white/70 ${MONO}`}>
                {detail}
              </span>
            )
          )}
        </span>
      ) : null}
    </>
  );
}

/**
 * Duration, timestamp and result size (TASK-1979 band order). Below 32rem of
 * the enclosing `@container/tool-card` a completed call's result size takes
 * duration's slot (TASK-2004); running calls and calls without a size keep
 * the timer. Callers append their own controls inside.
 */
export function ToolCardHeaderMeta({ call, children }: { call: ToolActivityCall; children?: React.ReactNode }) {
  const resultText = React.useMemo(() => call.status !== "completed" ? null
    : typeof call.result === "string" ? call.result
      : call.result != null ? JSON.stringify(call.result) : null, [call.result, call.status]);
  const resultTokens = call.status === "completed" ? formatResultTokens(call.resultMeta, resultText, call.name) : null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5 text-caption tabular-nums text-white/75">
      <span className={resultTokens ? "hidden @[32rem]/tool-card:contents" : "contents"}><ToolCallElapsed call={call} /></span>
      <span className="hidden @[32rem]/tool-card:contents"><ToolCallTimestamp call={call} /></span>
      {resultTokens && (
        <span className={`whitespace-nowrap ${RESULT_TOKEN_TONE_CLASSES[resultTokens[2]].value}`} title={resultTokens[3]}>{resultTokens[0]} <span className={RESULT_TOKEN_TONE_CLASSES[resultTokens[2]].unit}>{resultTokens[1]}</span></span>
      )}
      {children}
    </span>
  );
}
