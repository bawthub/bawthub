"use client";
// Layout rules for tool cards: agent-skills bawthub/references/design-system.md, "Tool call cards".
import React, { useState, useCallback, useMemo, useRef } from "react";
import {
  ChevronDown,
  ChevronRight,
  Maximize2,
  WrapText,
} from "lucide-react";
import { isWritingArgs, type ToolActivityCall } from "./activity/agentActivity";
import ToolCallFullscreenModal from "./ToolCallFullscreenModal";
import { enlargesWhenOpen, OpenStepPictures, StepAttachmentStrip } from "./StepPictures";
import { imageAttachments } from "./useChatStore";
import { isLongDraft } from "./toolCardExpansion";
import { useToolCardExpansion } from "./useToolCardExpansion";
import { findableText, useDeferredToolCard, useRememberedToolCardShape } from "./deferredToolCards";
import { isAskUserQuestionCall, toolReaderKey } from "./toolIdentity";
import { AskUserQuestionInline } from "./AskUserQuestionInline";
import { useChatStore } from "./useChatStore";
import { approvalRequestIdForCall } from "./approvalMatch";
import { adminOutcome, isAdminRequest } from "./adminRequest";
import { useChatPaneBot } from "./chatPaneBot";
import { usePreference } from "@/lib/preferences";
import { displayToolName, normalizeToolName } from "./toolPresentation";
import { getToolMeta } from "./toolRegistry";
import { TOOL_FOOTERS, TOOL_RESULT_BODIES, toolFooterId, toolResultRendererId } from "./toolResults/registry";
import { findToolResultEntry, holdsOnlyPictures, type HoldsPictures, type ToolResultSummaryEntry } from "./toolResults/summaries";
import { useCompleteResultCall, useCompleteWorkingMemoryWrite } from "./toolResults/useCompleteResultCall";
import { isWorkingMemoryWriteName } from "./toolResults/workingMemoryResults";
import { PlaygroundSendBody } from "./toolResults/ControlBodies";
import { TOOL_WRAP_KEY, DEFAULT_TOOL_WRAP } from "./toolWrap";
import { WrapContext } from "./toolBodies/ToolBodyLayout";
import { BashBody } from "./toolBodies/BashBody";
import { ReadBody, ViewBody, WriteBody, EditBody, FileChangeBody, TaskStopBody, SendMessageBody, MultiEditBody, GlobBody, GrepBody, TaskBody, WebFetchBody, WebSearchBody, EditBodyFullscreen, MultiEditBodyFullscreen } from "./toolBodies/NativeToolBodies";
import { GenericClaudeBody } from "./toolBodies/GenericToolBodies";

import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import ToolResultDisclosure from "./ToolResultDisclosure";
import ToolCallStatus from "./ToolCallStatus";
import { ToolCardHeaderMeta, ToolCardHeaderSummary, ToolCardPathLine } from "./ToolCardHeaderInfo";
import { isToolQueued } from "./activity/toolTiming";
import { useToolDraft } from "./toolDrafts";
import ComputerAccessCard, { asksForComputer, isComputerAccessRequestName } from "./ComputerAccessCard";
import BugReportCard, { draftedBugReport } from "./BugReportCard";
import PageHandoffCard from "./PageHandoffCard";
import { handedPage } from "./toolResults/browserResults";
import { asSecretShowCall } from "./secretShow";
import ActiveToolPreview, { ToolDraftPane, ToolDraftPreview } from "./ActiveToolPreview";
import ToolCardCopyButton from "./toolResults/ToolCardCopyButton";
import ToolCardBodyFrame from "./ToolCardBodyFrame";
import { useToolPaneMask } from "./useToolPaneMask";
import { ToolRequestState } from "./toolResults/ToolRequestResponse";
import { TOOL_HEADER_SPACING } from "./toolCardSpacing";
import ToolTypeChip from "./ToolTypeChip";
import { isRecallToolName } from "./recallResult";
import { AgentSubagentBody, useAgentLifecycleCall, useResumedAgentSend } from "./toolBodies/AgentSubagentBody";
import { DelegatedApprovalFooter, PendingApprovalToolBody, ResolvedApprovalBody } from "./toolBodies/ApprovalToolBody";
import { TOOL_CARD_GLASS, TOOL_OUTCOME_TONE, toolOutcome, type Outcome } from "./outcomeTone";
import { ToolCardToggleContext, ToolFullViewContext } from "./toolFullView";
import { useHeadBelowTopBars } from "./viewport/transcriptRows";
import { useLandedName } from "./viewport/backgroundJobsPane";
export { AgentSubagentBody } from "./toolBodies/AgentSubagentBody";


/* ─── Helpers ─────────────────────────────────────────── */

// Tool names, routing and header meta live in ./toolPresentation, ./toolMeta
// and ./toolRegistry (TASK-1984: one registry, one card) so this module exports
// ONLY React components (required for Fast Refresh).

export function ClaudeToolBodyFullscreen({ call }: { call: ToolActivityCall }) {
  // Edit/MultiEdit get split-view diffs in fullscreen — that's the real upgrade.
  // Everything else reuses the inline body; the ToolCallFullscreenModal's CSS
  // override (`.tool-fullscreen pre { max-height: none }`) removes scroll caps.
  switch (normalizeToolName(call.name)) {
    case "Edit":         return <EditBodyFullscreen call={call} />;
    case "MultiEdit":    return <MultiEditBodyFullscreen call={call} />;
    default:             return <ClaudeToolBody call={call} expanded />;
  }
}

/* ─── TASK-344: Agent / Workflow sub-agent activity body ──── */

/** Soft border color for the Agent/Workflow container frame. The Agent card
 *  drops its box and instead draws a bracket that frames the title at the top
 *  (rounded top, borders on top/left/right of the header) with the side borders
 *  continuing down the body — the "line drawn into the title frame". */
/** Agent container frame carries the AgentReportCard outcome hue (TASK-1979):
 *  emerald done, sky running, rose failed, amber interrupted. */
const AGENT_FRAME_RGB: Record<Outcome, string> = {
  done: "52,211,153",
  running: "56,189,248",
  failed: "251,113,133",
  interrupted: "251,191,36",
};

/** Body: solid outcome rail down the left, faint side/bottom rim, tinted fill
 *  and the report card's soft glow, closing with rounded bottom corners. */
function agentFrameSideStyle(outcome: Outcome): React.CSSProperties {
  const c = AGENT_FRAME_RGB[outcome];
  return {
    borderStyle: "solid",
    borderColor: `rgba(${c},0.28)`,
    borderTopWidth: 0,
    borderBottomWidth: 1,
    borderLeftWidth: 2,
    borderRightWidth: 1,
    borderLeftColor: `rgba(${c},0.6)`,
    borderBottomLeftRadius: 8,
    borderBottomRightRadius: 8,
    // Near-black so the sub-agent's prompt/response text reads cleanly (the user live-tune).
    background: "#05080c",
    boxShadow: `0 12px 36px -16px rgba(${c},0.45)`,
  };
}

/** Header: same rim with the report card's left-to-right outcome wash. */
function agentFrameHeaderStyle(outcome: Outcome): React.CSSProperties {
  const c = AGENT_FRAME_RGB[outcome];
  return {
    borderColor: `rgba(${c},0.45)`,
    borderLeftWidth: 2,
    borderLeftColor: `rgba(${c},0.6)`,
    background: `linear-gradient(90deg, rgba(${c},0.2), rgba(${c},0.04) 60%, transparent), #05080c`,
  };
}

/* ─── Route to body renderer ──────────────────────────── */

// Bodies dispatch on `normalizeToolName` (TASK-1984), so Codex's `shell`
// reaches BashBody, `image_view` ReadBody, `web_search` WebSearchBody and its
// bare MCP names the same result renderers as Claude's `mcp__` names. The
// provider is not consulted: history and HTTP-stream calls often lack it.

// "Which pending approval (if any) owns this tool call" lives in ./approvalMatch
// — a single-assignment matcher shared by ClaudeToolBody (renders the card) and
// the main card (decides auto-expand) so the two never drift, and so one
// approval can never paint more than one card.

function ClaudeToolBody({ call, expanded = false }: { call: ToolActivityCall; expanded?: boolean }) {
  // TASK-305: if this tool call is awaiting an approval decision, render the
  // dedicated inline Approve/Deny card in place of the generic body. Resolve
  // the requestId for this call (== its tool_use_id, or a turn-scoped match —
  // only one approval can be awaiting per turn) and hand it to the SHARED
  // ApprovalCard. This is a SEPARATE surface from AskUserQuestion — different
  // event, different semantics — sharing only the render location. Hooks run
  // unconditionally (always rendered as JSX).
  const approvalBot = useChatPaneBot() ?? "";
  const approvalBucket = useChatStore((s) => s.pendingApprovalsByBot[approvalBot]);
  const approvalRequestId = approvalRequestIdForCall(approvalBucket, call, approvalBot);
  const resumedAgentSend = useResumedAgentSend(call);
  if (approvalRequestId) {
    return <PendingApprovalToolBody call={call} botId={approvalBot} requestId={approvalRequestId} expanded={expanded} />;
  }

  // TASK-305 (persistence): on history load, show the resolved approval state
  // for the gated call. This is the card that REQUESTED approval — the
  // re-attempt card on the continuation turn already shows `preapproved`. Here
  // we render what decision was made so the audit trail survives refresh.
  if (call.approvalStatus && !approvalRequestId) {
    if (isAdminRequest(call.name)) {
      return <div className="space-y-2">
        <p role="status" className="text-label font-semibold">{call.status === "pending" && call.approvalStatus === "approved" ? "Working…" : adminOutcome(call.result, call.approvalStatus, call.arguments)}</p>
        <details><summary className="cursor-pointer text-caption">Technical request and result</summary>
          <ResolvedApprovalBody call={call} expanded={expanded} />
        </details>
      </div>;
    }
    return <ResolvedApprovalBody call={call} expanded={expanded} />;
  }

  // TASK-1963: a SendMessage that resumed a sub-agent nests its tool calls.
  if (resumedAgentSend) return <AgentSubagentBody call={call} expanded={expanded} />;

  // AskUserQuestion is a first-class interactive tool — render the inline
  // picker (or the answered/expired echo) instead of the generic JSON body.
  // Match by suffix so an MCP-namespaced variant (mcp__<server>__AskUserQuestion)
  // still resolves to the same renderer.
  if (isAskUserQuestionCall(call)) {
    return <AskUserQuestionInline call={call} />;
  }

  // Readable per-tool result renderers (toolResults/registry) come before any
  // per-tool special case, so a registered tool always reaches its renderer.
  // Errors and unfamiliar results still use the normal generic body.
  const resultRenderer = toolResultRendererId(call.name);
  const ResultBody = resultRenderer ? TOOL_RESULT_BODIES[resultRenderer] : undefined;
  if (ResultBody) {
    const fallback = normalizeToolName(call.name) === "WebSearch"
      ? <WebSearchBody call={call} expanded={expanded} />
      : <GenericClaudeBody call={call} expanded={expanded} />;
    return <ResultBody call={call} expanded={expanded} fallback={fallback} />;
  }

  switch (normalizeToolName(call.name)) {
    case "Bash":         return <BashBody call={call} expanded={expanded} />;
    case "Read":         return <ReadBody call={call} expanded={expanded} />;
    case "View":         return <ViewBody call={call} expanded={expanded} />;
    case "Write":        return <WriteBody call={call} expanded={expanded} />;
    case "Edit":         return <EditBody call={call} expanded={expanded} />;
    case "MultiEdit":    return <MultiEditBody call={call} expanded={expanded} />;
    case "Glob":         return <GlobBody call={call} expanded={expanded} />;
    case "Grep":         return <GrepBody call={call} expanded={expanded} />;
    case "Task":         return <TaskBody call={call} expanded={expanded} />;
    case "Agent":        return <AgentSubagentBody call={call} expanded={expanded} />;
    case "Workflow":     return <AgentSubagentBody call={call} expanded={expanded} />;
    case "TodoWrite":    return <GenericClaudeBody call={call} expanded={expanded} />;
    case "NotebookEdit": return <GenericClaudeBody call={call} expanded={expanded} />;
    case "NotebookRead": return <ReadBody call={call} expanded={expanded} />;
    case "WebFetch":     return <WebFetchBody call={call} expanded={expanded} />;
    case "WebSearch":    return <WebSearchBody call={call} expanded={expanded} />;
    case "file_change":  return <FileChangeBody call={call} expanded={expanded} />;
    // TASK-3605: the artifact card under the tool card is the result; the body
    // keeps only revision and read state.
    case "playground_send": return <PlaygroundSendBody call={call} expanded={expanded} fallback={<GenericClaudeBody call={call} expanded={expanded} />} />;
    case "TaskStop":     return <TaskStopBody call={call} expanded={expanded} fallback={<GenericClaudeBody call={call} expanded={expanded} />} />;
    case "SendMessage":  return <SendMessageBody call={call} expanded={expanded} fallback={<GenericClaudeBody call={call} expanded={expanded} />} />;
    default:             return <GenericClaudeBody call={call} expanded={expanded} />;
  }
}

/* ─── Main card ───────────────────────────────────────── */

type ClaudeToolCallCardProps = React.ComponentProps<typeof ClaudeToolCallCardImpl>;

/** A card the reader opened loads everything the call returned, not the stored
 *  preview of it. Only an opened card subscribes to that. */
function CompleteToolBody({ call }: { call: ToolActivityCall }) {
  return <ClaudeToolBody call={useCompleteResultCall(call, { enabled: true })} expanded />;
}

/** TASK-2391: a working-memory write's outcome lives in its complete result,
 *  so its card reads the stored result once the preview was cut. */
function CompleteWorkingMemoryWriteCard(props: ClaudeToolCallCardProps) {
  return <ClaudeToolCallCardImpl {...props} call={useCompleteWorkingMemoryWrite(props.call)} />;
}

const cardShapeKey = (call: ToolActivityCall, density: ClaudeToolCallCardProps["groupViewLevel"]) => `${toolReaderKey(call)}|${density ?? ""}`;

function ClaudeToolCallCardEntry(given: ClaudeToolCallCardProps) {
  const call = useMemo(() => asSecretShowCall(given.call), [given.call]);
  const props = { ...given, call };
  // The question is the whole card: a tool header with a green check would read as already allowed.
  // Always drawn, so a link can land on it.
  if (isComputerAccessRequestName(call.name) && asksForComputer(call)) {
    return <ComputerAccessCard turnId={call.turnId} anchor={`tool:${toolReaderKey(call)}`} shapeKey={cardShapeKey(call, props.groupViewLevel)} />;
  }
  // One line with its own Review, at every density, and always drawn like the question above.
  const drafted = draftedBugReport(call);
  if (drafted) {
    return <BugReportCard call={call} receipt={drafted} anchor={`tool:${toolReaderKey(call)}`} shapeKey={cardShapeKey(call, props.groupViewLevel)} />;
  }
  return <DeferredToolCallCard {...props} secret={call !== given.call} />;
}

function DeferredToolCallCard({ secret, ...props }: ClaudeToolCallCardProps & { secret: boolean }) {
  // TASK-3895: a finished card far from the view is a box holding only its text for now.
  const landedName = useLandedName(toolReaderKey(props.call));
  // A page the user has to answer is always drawn, so a link can land on it.
  const page = useMemo(() => handedPage(props.call), [props.call]);
  const pictures = useMemo(() => holdsOnlyPictures(props.call), [props.call]);
  const box = useDeferredToolCard(cardShapeKey(props.call, props.groupViewLevel), props.call.status === "pending" || !!landedName || !!page,
    () => findableText(props.call.name, props.call.arguments, props.call.result), pictures === true);
  if (box) return box;
  return isWorkingMemoryWriteName(props.call.name)
    ? <CompleteWorkingMemoryWriteCard {...props} landedName={landedName} />
    // A command that turns out to be a password card opens as one.
    : <ClaudeToolCallCardImpl key={secret ? "secret" : "own"} {...props} pictures={pictures} landedName={landedName} />;
}

/** A tool with no entry in the result registry. */
const NO_TRAITS: ToolResultSummaryEntry = { id: "", matches: () => false };

const ARRIVING_MS = 5000;
/** Running, or so fresh that a quick call finished before its card appeared. */
function justStarted(call: ToolActivityCall): boolean {
  return call.status === "pending" || Date.now() - Date.parse(call.createdAt) < ARRIVING_MS;
}

function ClaudeToolCallCardImpl({
  call: rawCall,
  defaultExpanded,
  groupViewLevel = null,
  followed = false,
  pictures = false,
  landedName,
  onUserOverride,
}: {
  call: ToolActivityCall;
  defaultExpanded: boolean;
  /** Bulk density default; manual expansion overrides only this card. */
  groupViewLevel?: "minimal" | "preview" | "expanded" | null;
  /** Something is drawn after this card in the reply. */
  followed?: boolean;
  /** `holdsOnlyPictures`: the card takes a picture column of its group. */
  pictures?: HoldsPictures;
  /** The reader jumped here from the running-jobs list (BackgroundJobList). */
  landedName?: string;
  /** Records user interaction without changing sibling density. */
  onUserOverride?: () => void;
}) {
  // TASK-2367: Agent containers report the sub-agent's lifecycle, not the
  // async launch call's immediate "completed".
  const call = useAgentLifecycleCall(useToolDraft(rawCall));
  // AskUserQuestion is an interactive picker the user MUST be able to see and
  // act on — never let group density collapse/clip/omit it (TASK-269: the old
  // bug was the picker hiding inside a collapsed tool card).
  const isAskUserQuestion = isAskUserQuestionCall(call);
  // TASK-305: a pending Approve/Deny card is an interactive surface the user
  // MUST see and act on — same treatment as AskUserQuestion. Auto-expand it and
  // never let group density clip/omit it.
  const approvalBot = useChatPaneBot() ?? "";
  const approvalBucket = useChatStore((s) => s.pendingApprovalsByBot[approvalBot]);
  const hasPendingApproval = !!approvalRequestIdForCall(approvalBucket, call, approvalBot);
  const mustStayOpen = isAskUserQuestion || hasPendingApproval;
  // Agent/Workflow cards are containers for nested tool cards. Under any group
  // density their body renders FULL (unclamped) so EVERY nested tool card flows,
  // instead of being clipped to the 160px preview clamp (which showed only a few
  // children). The nested children still follow the group density themselves —
  // minimal rows in minimal, preview cards in preview, etc. Clamping the
  // container hid most of its tools; full expansion is the fix.
  const resumedAgentSend = useResumedAgentSend(call);
  const meta = getToolMeta(call.name);
  const isAgentContainer = !!meta.container || resumedAgentSend;
  const traits: ToolResultSummaryEntry = findToolResultEntry(call.name) ?? NO_TRAITS;
  const bodyAlwaysShown = !!traits.bodyAlwaysShown;
  const Footer = TOOL_FOOTERS[toolFooterId(call.name)];
  const { expanded: showExpanded, hideBody, autoPreview, draftPreview, liveOpen, fullClamp, ownsRow, layoutPolicy, failed, setExpanded, pinPreview, fullView, toggle } = useToolCardExpansion({
    call, density: groupViewLevel,
    // It opens by itself; the reader can still fold it (TASK-3871).
    defaultExpanded: defaultExpanded || !!traits.opensItself,
    mustStayOpen,
    isContainer: isAgentContainer || !!traits.opensItself,
    opensToSummary: isAgentContainer,
    // TASK-2094: a queued delivery has nothing to show but its own status;
    // it stays a header row until the delivery starts.
    holdCollapsed: bodyAlwaysShown && isToolQueued(call),
    opensWhileWriting: !bodyAlwaysShown,
    followed,
    onUserOverride,
  });
  // TASK-3396: a bot send always shows its full body, so its body controls
  // (wrap, fullscreen) and unclamped text follow the body, not the chevron.
  const bodyOpen = showExpanded || bodyAlwaysShown;
  const keepOpen = useCallback(() => setExpanded(true), [setExpanded]);
  const [fullscreen, setFullscreen] = useState(false);
  /** The page this step put in front of the user, for as long as it can be open (TASK-4620). */
  const page = useMemo(() => handedPage(rawCall), [rawCall]);
  const bigPictures = bodyOpen && !hideBody && !page && enlargesWhenOpen(call.name);
  // Output and diffs share the global wrap default; local overrides win.
  // Output follows this value everywhere; shell commands follow it on phones and always wrap on desktop (TASK-3965). file_change has only path/status, no wrap control.
  const [globalWrap] = usePreference<boolean>(TOOL_WRAP_KEY, DEFAULT_TOOL_WRAP);
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null);
  // A card opened to its full view wraps, so no line runs off the edge; its wrap button still wins.
  const wrap = wrapOverride ?? (fullView || (meta.defaultWrap ?? globalWrap));
  const wrappable = !meta.noWrap;
  const isCompleted = call.status === "completed";
  const Icon = meta.icon;
  const displayName = displayToolName(call.name);
  const receiptHeader = isCompleted && !!traits.resultHeader;
  // Tool-card body text scales with the "Bubbles" size setting. Custom
  // properties inherit through the DOM, so setting `--tool-fs` on the card
  // root feeds every nested body renderer (which uses
  // `text-tool`) without threading a prop.
  const bubbleSize = useChatBubbleSizeClasses();
  // Agent/Workflow cards are containers for a sub-agent's nested tools. They
  // drop the card box entirely in favor of a faded left-edge gradient line, so
  // the whole sub-agent run reads as one bracketed group, not a boxed card.
  // Keep specialized file/diff/agent bodies; shell and MCP calls need an input-first layout.
  const inputFirst = !!meta.inputFirst;
  const activePreview = inputFirst && call.status === "pending" && !mustStayOpen && !isAgentContainer && !call.approvalStatus && !bodyAlwaysShown;
  // TASK-3764: a card opened by its draft follows the newest line. So does a Med
  // shell/MCP card, whose running preview would show only the first lines.
  // Opened while it is written, any card shows that same text in a taller pane;
  // its formatted body waits for the finished arguments. Surfaces the reader
  // must act on (a question, an approval) keep their own body.
  // Once something is drawn after an open card its arguments are finished, so it
  // takes the formatted body's height in that same render (TASK-3873).
  const writing = isWritingArgs(call) && !mustStayOpen && !(followed && showExpanded);
  // A card that opened itself keeps that pane until it folds, so its text never
  // jumps between two layouts; output that arrives meanwhile needs the full body.
  const draftPane = showExpanded && (writing || (liveOpen && call.result == null));
  const earlyFold = fullClamp && !autoPreview && call.status === "pending" && call.result == null;
  const showsDraft = earlyFold || draftPreview || draftPane || (activePreview && writing);
  const outcome = toolOutcome(call.status, failed);
  const tone = TOOL_OUTCOME_TONE[outcome];
  // TASK-2026: Frame fill cut out under panes when panes are see-through.
  const cardRef = useRef<HTMLDivElement>(null);
  // Any rendered body has panes (collapsed cards show Request/Response too).
  useToolPaneMask(cardRef, !hideBody && !isAgentContainer);
  useHeadBelowTopBars(cardRef, fullView);
  useRememberedToolCardShape(cardRef, cardShapeKey(rawCall, groupViewLevel));
  // Only a card that arrives while the reader watches fades in. Fading every
  // card of an opened chat cost half the switch in Safari (TASK-3895). A body
  // opened later still fades.
  const [arriving] = useState(() => justStarted(rawCall));
  const [bodyFades, setBodyFades] = useState(arriving || hideBody);
  if (hideBody && !bodyFades) setBodyFades(true);

  return (
    <ToolRequestState key={toolReaderKey(call)}>
      <div
        ref={cardRef}
        data-tool-arriving={arriving || undefined}
        // A picture card keeps its column through its own running preview (TASK-4809).
        data-tool-expanded={showExpanded && !hideBody} data-tool-owns-row={(ownsRow && !(pictures === true && autoPreview)) || !!page}
        data-tool-pictures={pictures || undefined}
        data-tool-full-view={fullView || undefined}
        data-tool-layout-policy={layoutPolicy} data-tool-failed={failed} data-tool-status={call.status}
        data-tool-outcome={isAgentContainer ? "container" : call.preapproved ? "preapproved" : outcome}
        data-scroll-anchor={`tool:${toolReaderKey(call)}`} data-landed-on={landedName ? true : undefined}
        onPointerDown={pinPreview} onFocusCapture={pinPreview}
        style={{ "--tool-fs": bubbleSize.toolText, "--tool-header-fs": bubbleSize.toolHeaderText } as React.CSSProperties}
        // `transition-colors` (not `transition-all`): only border / background
        // tween. With `transition-all`, the wrapper animates implicit layout
        // properties when the card mounts pre-expanded (autoExpandTools pref
        // on) or grows mid-stream as the streamed result fills in. Each frame
        // of that animation triggers the parent virtualizer's `measureElement`
        // ResizeObserver, recomputes `getTotalSize()`, and shifts every row
        // below the active card — visible as a continuous flash on rows the
        // user is reading. Restricting to colors preserves the hover affordance
        // without animating layout.
        className={
          isAgentContainer
            ? // Agent/Workflow container: NO card box. The toolrun bracket line
              // (owned by AssistantTurn, to the left) already runs down this
              // group; here we just drop the border/bg/rounded "table" so that
              // single line is the only stroke, and frame the title header below.
              "tool-card @container/tool-card group/card relative"
            : `tool-card @container/tool-card group/card relative overflow-clip rounded-lg border transition-colors duration-200 ${
                call.preapproved
                  ? // TASK-305: pre-approved re-attempt — unmistakable gold border + glow
                    // so it reads at a glance as "ran with prior authorization". The
                    // amber ring only holds while pending; on completion the status dot
                    // (green check / red ✕) carries the outcome, so failure isn't hidden.
                    `border-amber-400/60 bg-amber-500/[0.05] shadow-lg shadow-amber-900/20${call.status === "pending" ? " ring-1 ring-amber-400/40" : ""}`
                  // TASK-1979: frosted card whose outcome hue (shared with
                  // AgentReportCard) carries rim, glow and header wash. Success
                  // stays faint; failed / running / interrupted stand out.
                  : `${TOOL_CARD_GLASS} ${tone.rim} ${tone.glow}${showExpanded && outcome === "done" ? " shadow-md shadow-black/25" : ""}`
              }`
        }
      >
        {/* ── Header row (just status + badge + meta + chevron) ──
            Rendered as a role="button" div, NOT a <button>: it contains the
            inline wrap/fullscreen control <button>s below, and a <button>
            cannot legally nest another (hydration error / invalid DOM). The
            div keeps click-to-expand and adds keyboard (Enter/Space) parity. */}
        <div
          role="button"
          tabIndex={0}
          data-tool-toggle={groupViewLevel === "expanded" ? undefined : "card"}
          onClick={toggle}
          aria-expanded={showExpanded && !hideBody}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggle();
            }
          }}
          className={`tool-card-head group/tool-header flex w-full cursor-pointer items-center ${TOOL_HEADER_SPACING} text-left transition-colors ${
            isAgentContainer
              ? // Title header frame: top + side borders with rounded top corners,
                // open at the bottom. The left border continues down the body
                // below, so the whole thing reads as one bracket whose top draws
                // into a frame around the Agent title (TASK-344 design).
                "rounded-t-md border border-b-0"
              : // TASK-1979: outcome-hue gradient wash across the header.
                `bg-gradient-to-r to-transparent ${tone.head}`
          }`}
          style={isAgentContainer ? agentFrameHeaderStyle(outcome) : undefined}
        >
          <ToolCallStatus call={call} />

          {/* Primary header text shares one step above effective content, never
              shrinking the enlarged badge. Agent/Workflow keeps its frame border. */}
          <ToolTypeChip meta={meta} icon={Icon} name={displayName} narrowName={isRecallToolName(call.name) ? "Recall" : undefined} framed={isAgentContainer} />

          {/* TASK-2085: marker, descriptor, one-line detail, then duration /
              timestamp / result size — identical in minimal, collapsed,
              expanded and fullscreen. Only the controls below vary. */}
          <ToolCardHeaderSummary call={call} preferResult={receiptHeader} />

          <ToolCardHeaderMeta call={call}>
            {/* TASK-3199: one copy for the whole call, in every density. */}
            <ToolCardCopyButton call={call} />
            {bodyOpen && !hideBody && (
              <>
                {wrappable && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setWrapOverride(!wrap); }}
                    className={`ml-1 rounded p-0.5 transition-colors ${wrap ? "text-cyan-300/70 hover:text-cyan-200" : "text-white/40 hover:text-white/70"}`}
                    title={wrap ? "Scroll horizontally" : "Wrap lines"}
                  >
                    <WrapText className="h-3 w-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); setFullscreen(true); }}
                  className="rounded p-0.5 text-white/40 transition-colors hover:text-white/70"
                  title="Fullscreen"
                >
                  <Maximize2 className="h-3 w-3" />
                </button>
              </>
            )}
            {showExpanded ? (
              <ChevronDown className="ml-0.5 h-3 w-3 text-white/50 transition-colors group-hover/tool-header:text-white/90" />
            ) : (
              <ChevronRight className="ml-0.5 h-3 w-3 text-white/50 transition-colors group-hover/tool-header:text-white/90" />
            )}
          </ToolCardHeaderMeta>
        </div>
        {/* The header cuts a long name; the reader came here for this job. */}
        {landedName && <div data-landed-name className="px-3 py-2 text-left text-body text-white/85 [overflow-wrap:anywhere]">{landedName}</div>}
        {showExpanded && !hideBody && !draftPane && <ToolCardPathLine call={call} className="px-2 pb-1" />}
        {bigPictures && <OpenStepPictures attachments={call.attachments} className="px-1 pt-1" />}

        {/* ── Body — omitted entirely when `groupViewLevel === "minimal"`
            (single-line / header-only view).  Otherwise the same panels in
            both states; collapsed = clipped height. ── */}
        {!hideBody && (
          <ToolFullViewContext.Provider value={fullView}>
          <ToolCardToggleContext.Provider value={groupViewLevel === "expanded" ? null : toggle}>
          <WrapContext.Provider value={wrap}>
            <ToolCardBodyFrame
              expanded={bodyOpen}
              autoPreview={autoPreview}
              activePreview={activePreview || showsDraft}
              fullClamp={fullClamp}
              fades={bodyFades}
              // A short call held at the full clamp sits at its top, where its result will too.
              tail={call.status === "pending" && !autoPreview && !(earlyFold && !isLongDraft(call.arguments))}
              containerStyle={isAgentContainer ? agentFrameSideStyle(outcome) : undefined}
              onExpand={toggle}
            >
              {draftPane
                ? <ToolDraftPane call={call} onKeepOpen={liveOpen ? keepOpen : undefined} />
                : showsDraft
                ? <ToolDraftPreview call={call} fill={earlyFold} />
                : activePreview
                  ? <ActiveToolPreview call={call} expanded={showExpanded} />
                  : fullView
                    ? <CompleteToolBody call={call} />
                    : <ClaudeToolBody call={call} expanded={bodyOpen} />}
              {isCompleted && <ToolResultDisclosure meta={call.resultMeta} title={`${displayName} result`} />}
            </ToolCardBodyFrame>
          </WrapContext.Provider>
          </ToolCardToggleContext.Provider>
          </ToolFullViewContext.Provider>
        )}

        {/* ── Inline media (TASK-483) — screenshots this tool call produced,
            stamped by the tool_end SSE event. Rendered OUTSIDE the hideBody
            gate: the screenshot is the payoff of the call, so it stays
            visible even in minimal / collapsed density. Same thumb + lightbox
            affordance as the end-of-turn grid in AssistantTurn.
            An open step that shows its pictures big keeps only its files here. ── */}
        {page && <PageHandoffCard page={page} still={imageAttachments(call.attachments)[0]} />}
        {!page && <StepAttachmentStrip className={hideBody ? "pt-2" : "pt-1"}
          attachments={bigPictures ? call.attachments?.filter((att) => att.kind !== "image") : call.attachments} />}
        {Footer && <Footer call={call} />}
        {/* TASK-1973: a delegated decision stays fully visible at every density —
            outside the body frame so the preview clamp can't clip it. */}
        {!hasPendingApproval && <DelegatedApprovalFooter call={call} />}
      </div>

      {/* ── Fullscreen modal ── */}
      {fullscreen && (
        <ToolCallFullscreenModal
          call={call}
          onClose={() => setFullscreen(false)}
        >
          <WrapContext.Provider value={wrap}>
            {enlargesWhenOpen(call.name) && <OpenStepPictures attachments={call.attachments} className="pb-1" />}
            {writing ? <ToolDraftPane call={call} fullscreen /> : <ClaudeToolBodyFullscreen call={call} />}
            <DelegatedApprovalFooter call={call} />
            {isCompleted && <ToolResultDisclosure meta={call.resultMeta} title={`${displayName} result`} />}
          </WrapContext.Provider>
        </ToolCallFullscreenModal>
      )}
    </ToolRequestState>
  );
}

// Memoized: the in-flight AssistantTurn re-renders on every throttled-content
// tick (~7Hz) AND every tool-activity update, but a card only needs to re-render
// when ITS OWN `call` changes. Without this, each AssistantTurn re-render re-ran
// EVERY card's body (ClaudeToolBody → ToolDiffViewer → markdown + icons),
// turning each mid-stream tool update into an O(cards) re-render — measured as a
// ~50ms synchronous render that dropped frames (the "streaming flash"; perf
// trace: two such renders = two flashes). `call` is reference-stable for
// unchanged calls (mergeActivityCalls reuses entries), and the other props are
// primitives, so the default shallow compare lets unchanged cards bail — a tool
// update now re-renders just the one card whose call changed.
const ClaudeToolCallCard = React.memo(ClaudeToolCallCardEntry);
ClaudeToolCallCard.displayName = "ClaudeToolCallCard";
export default ClaudeToolCallCard;
