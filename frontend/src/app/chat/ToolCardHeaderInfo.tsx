"use client";

/**
 * TASK-2085: the informational part of a tool card's header row, shared by
 * the inline card (collapsed, expanded, minimal) and the fullscreen modal so
 * the header reads the same in every state. Only the action icons and the
 * chevron/close control around it differ.
 */

import React from "react";
import { Lock } from "lucide-react";
import { isWritingArgs, type ToolActivityCall, wholeDescription } from "./activity/agentActivity";
import { isBackgroundCommand } from "./activity/callLifecycle";
import { formatResultTokens, RESULT_TOKEN_TONE_CLASSES } from "./activity/toolResultApi";
import { toolDescriptor, toolDetail } from "./toolMeta";
import { getToolMeta } from "./toolRegistry";
import { isMcpStyleToolName, normalizeToolName, toolNamespaceDescriptor } from "./toolPresentation";
import { toolResultSummary } from "./toolResults/summaries";
import { isRecallToolName, recallNarrowOutcome } from "./recallResult";
import { isStoredReviewHeader, useStoredReviewHeader } from "./toolResults/useStoredReviewHeader";
import { wakeupNarrowSummary } from "./toolResults/controlResults";
import { WakeupAudience } from "./toolResults/WakeupAudience";
import { WakeupNarrowOutcome } from "./toolResults/WakeupNarrowOutcome";
import { PathDetail } from "@/app/_components/PathDetail";
import { MiddleEllipsis } from "@/app/_components/MiddleEllipsis";
import { MONO } from "./toolBodies/ToolBodyLayout";
import { ToolCallElapsed, ToolCallTimestamp } from "./ToolCallHeaderStatus";
import { appliedFileSummary, changedFilePath, DiffStatChips } from "./toolBodies/appliedFileSummary";

/** `preferResult`: a completed receipt's result summary stays inline (one row,
 * truncated like every card) and takes the namespace descriptor's room on a
 * narrow card. */
type HeaderSummaryProps = { call: ToolActivityCall; preferResult?: boolean };

/** TASK-3737: a header is one line at every width. Below 32rem the card's own
 * copy button is the only one in the row. */
const NARROW_HIDDEN = "@max-[32rem]/tool-card:hidden";
/** A phone's card beside the open bot rail: what a finished call was (its path,
 * command or outcome) needs the room its size or duration takes. */
const VERY_NARROW_HIDDEN = "@max-[19rem]/tool-card:hidden";
/** A phone's closed wake-up card that says who it's for has room for when it fires or its size, not both.
 * Opening it swaps them: the body has the full time. */
const SIZE_YIELDS_TO_TIME = "[[data-wakeup-audience]~*_&]:group-aria-[expanded=false]/tool-header:@max-[28rem]/tool-card:hidden";

/** Pre-approved marker, descriptor and one-line detail (or applied-file summary). */
export function ToolCardHeaderSummary(props: HeaderSummaryProps) {
  if (isWritingArgs(props.call)) return <WritingSummary call={props.call} />;
  return isStoredReviewHeader(props.call)
    ? <StoredReviewHeaderSummary key={props.call.resultMeta?.recordId} {...props} />
    : <HeaderSummary {...props} />;
}

/** TASK-3764: while the model is still writing the args, the header holds one
 * fixed line, swapped once for the description when that is whole. It never
 * shows text growing; the body does that. An MCP tool's `description` is
 * content (a task's body), not a label for the call. */
function WritingSummary({ call }: { call: ToolActivityCall }) {
  const description = isMcpStyleToolName(call.name) ? "" : wholeDescription(call);
  const text = description || (normalizeToolName(call.name) === "Bash" ? "Writing command…" : "Writing…");
  return (
    <span data-tool-header-writing="1" title={description || undefined}
      className="min-w-0 flex-1 truncate text-tool-header italic text-white/65">
      {text}
    </span>
  );
}

/** TASK-2907: on a narrow card (below 32rem) the header truncates an applied
 * file's path, so an open card shows it in full on its own muted line. A running
 * change has the line too, so finishing doesn't add one (TASK-3873). Render inside a `@container/tool-card`. */
export function ToolCardPathLine({ call, className = "" }: { call: ToolActivityCall; className?: string }) {
  const filePath = changedFilePath(call);
  if (!filePath) return null;
  return (
    <div data-tool-path-line="1" className={`flex min-w-0 @[32rem]/tool-card:hidden ${className}`}>
      <PathDetail path={filePath} wrap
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
  // Below 32rem there is room for one: the description; the body has the command.
  const shellDescribed = normalizeToolName(call.name) === "Bash" && !!descriptor && !!command;
  const detail = command;
  const descriptorTitle = shellDescribed ? `${descriptor}\n$ ${command}` : descriptor;
  // File paths keep filename priority. Shell commands retain both ends, so a
  // long working directory cannot hide the distinguishing command suffix.
  // TASK-3877: a phone-width recall card has room for its outcome only; below 28rem,
  // so two cards side by side on desktop keep the count and question. Screen readers keep the whole line.
  const isWakeup = normalizeToolName(call.name) === "schedule_wakeup";
  const hasOutcome = !!toolResultSummary(call);
  const wakeup = hasOutcome && isWakeup ? wakeupNarrowSummary(call) : null;
  const narrowOutcome = wakeup ? <WakeupNarrowOutcome {...wakeup} /> : hasOutcome && isRecallToolName(call.name) ? recallNarrowOutcome(call) : null;
  const detailIsPath = !!detail && !!meta.pathDetail;
  const detailIsCommand = normalizeToolName(call.name) === "Bash";
  // TASK-2051: applied Edit/MultiEdit/Write name the file and ±counts here.
  const fileSummary = React.useMemo(() => appliedFileSummary(call), [call]);
  return (
    <>
      {isWakeup && <WakeupAudience call={call} />}
      {/* TASK-305: this re-attempt ran under the user's prior authorization. */}
      {call.preapproved && (
        <span
          className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider text-amber-200/95"
          title="Pre-approved: this command ran with your prior authorization."
        >
          <Lock aria-label="Pre-approved" className="h-2.5 w-2.5 shrink-0" />
          <span className={NARROW_HIDDEN}>Approved</span>
        </span>
      )}
      {/* TASK-3760: runs on after its launch, unlike an ordinary Bash call.
          TASK-4627: strong yellow, dark text without the header's dark outline. */}
      {isBackgroundCommand(call) && (
        <span
          className="shrink-0 rounded border border-yellow-300 bg-yellow-400/85 px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider text-black [text-shadow:none]"
          title="Runs in the background while the bot carries on"
        >
          Background
        </span>
      )}
      {fileSummary ? (
        // TASK-2907: the full path, directory truncating before the filename;
        // the counts never shrink.
        <span data-tool-file-summary="1" className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          <span data-tool-inline-path="1" className="flex min-w-0">
            <PathDetail path={fileSummary.filePath} copyClassName={NARROW_HIDDEN}
              className={`min-w-0 text-tool-header text-white/85 ${MONO}`} />
          </span>
          <span className="flex shrink-0 items-center gap-1">
            <DiffStatChips added={fileSummary.added} removed={fileSummary.removed} />
          </span>
        </span>
      ) : (descriptor || detail) ? (
        <span ref={summaryRef} data-tool-header-summary="1" title={namespaceOnly && command ? rawDescriptor : undefined}
          // A phone's wake-up card keeps room for the short clock ("22:45") or that it's over ("Cancelled", "Canc…" on the narrowest): a long bot name is cut instead.
          className={`flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden ${wakeup?.clock ? "group-aria-[expanded=false]/tool-header:@max-[28rem]/tool-card:min-w-8" : wakeup?.ended ? "group-aria-[expanded=false]/tool-header:@max-[19rem]/tool-card:min-w-9 group-aria-[expanded=false]/tool-header:@min-[19rem]/tool-card:@max-[28rem]/tool-card:min-w-14" : ""}`}>
          {descriptor && (
            <span title={descriptorTitle} className={`truncate text-tool-header italic text-white/65 ${shellDescribed ? "min-w-0 flex-1 @[32rem]/tool-card:max-w-[45%] @[32rem]/tool-card:flex-none" : detail ? "max-w-[45%] shrink-0" : "min-w-0 flex-1"} ${preferResult && detail ? "hidden @[32rem]/tool-card:inline" : ""}`}>
              {descriptor}
            </span>
          )}
          {detail && (
            detailIsPath ? (
              <PathDetail path={detail} copyClassName={NARROW_HIDDEN} className={`min-w-0 flex-1 text-tool-header text-white/70 ${MONO}`} />
            ) : detailIsCommand ? (
              <MiddleEllipsis text={detail} className={`${shellDescribed ? NARROW_HIDDEN : ""} flex-1 text-tool-header text-white/70 ${MONO}`} />
            ) : (
              <>
                <span title={detail} className={`min-w-0 flex-1 truncate text-tool-header text-white/70 ${MONO} ${narrowOutcome ? "@max-[28rem]/tool-card:sr-only" : ""}`}>
                  {detail}
                </span>
                {narrowOutcome && (
                  <span aria-hidden="true" title={detail} data-narrow-outcome="1"
                    className={`hidden min-w-0 flex-1 truncate text-tool-header text-white/70 ${isWakeup ? "@container/wakeup-slot group-aria-[expanded=false]/tool-header:@max-[28rem]/tool-card:block" : "@max-[28rem]/tool-card:block"} ${MONO}`}>
                    {narrowOutcome}
                  </span>
                )}
              </>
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
  // TASK-3760: a background command's result is its launch notice, so its size says
  // nothing; the duration keeps the slot at every width.
  const resultTokens = call.status === "completed" && !isBackgroundCommand(call) ? formatResultTokens(call.resultMeta, resultText, call.name) : null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5 text-caption tabular-nums text-white/75">
      <span className={resultTokens ? "hidden @[32rem]/tool-card:contents" : call.status === "pending" ? "contents" : `contents ${VERY_NARROW_HIDDEN}`}><ToolCallElapsed call={call} /></span>
      <span className="hidden @[32rem]/tool-card:contents"><ToolCallTimestamp call={call} /></span>
      {resultTokens && (
        <span className={`whitespace-nowrap ${VERY_NARROW_HIDDEN} ${SIZE_YIELDS_TO_TIME} ${RESULT_TOKEN_TONE_CLASSES[resultTokens[2]].value}`} title={resultTokens[3]}>{resultTokens[0]} <span className={RESULT_TOKEN_TONE_CLASSES[resultTokens[2]].unit}>{resultTokens[1]}</span></span>
      )}
      {children}
    </span>
  );
}
