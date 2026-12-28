"use client";
import React from "react";
import { Check, Minus, X, Loader2, CornerUpLeft } from "lucide-react";
import { type ToolActivityCall, type SubagentInfo, toolCallFailed } from "../activity/agentActivity";
import { backgroundCommandCall, callTurnOver, isBackgroundCommand, returnedCall, workerLifecycle } from "../activity/callLifecycle";
import { useChatPaneBot } from "../chatPaneBot";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { useChatStore } from "../useChatStore";
import { ChildToolCallsContext, AgentReportOwnsResponseContext } from "../toolMeta";
import { useToolCardDensityResolver } from "../useToolCardDensity";
import { GroupedToolCards } from "../GroupedToolCards";
import { toolReaderKey } from "../toolIdentity";
import { buildResponseScope } from "../activity/llmResponses";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { agentReport } from "../agentDock/agentHandBack";
import { ToolResponse } from "../toolResults/ToolRequestResponse";
import { ToolBodyFooter } from "../toolResults/ToolResultParts";
import { useAgentGroup } from "../agentDock/useAgentDock";
import { AgentSummaryCard } from "../agentDock/AgentSummaryCard";
import { ToolCardToggleContext, useToolFullView } from "../toolFullView";

// Stable fallback arrays for Zustand selectors and absent child calls.
const EMPTY_SUBAGENTS: SubagentInfo[] = [];
const EMPTY_CHILD_CALLS: ToolActivityCall[] = [];
const NO_CALLS: ToolActivityCall[] = [];
/** Long sub-agent runs (100+ tools) rendered every child card and its JSON
 * preview at once, freezing the chat on bot switch (TASK-2008). Show the most
 * recent cards and let the user reveal earlier ones. */
export const SUBAGENT_CHILD_WINDOW = 20;

/** TASK-1963: a SendMessage that resumed a stopped sub-agent runs that worker
 *  under its own tool_use_id, so its tool calls arrive parented to the
 *  SendMessage. Such a card is an agent container exactly like Agent/Workflow.
 *  A plain message (nothing ran under it) keeps the ordinary body. */
export function useResumedAgentSend(call: ToolActivityCall): boolean {
  const botId = useChatPaneBot() ?? "";
  const toolUseId = call.name === "SendMessage" ? call.toolUseId ?? "" : "";
  // Every tool card runs this hook, and a context read re-renders the card past
  // its memo whenever the turn's child map is rebuilt. Only a SendMessage can
  // have children here, so only that card subscribes (`use` may be conditional).
  const hasChildCalls = !!toolUseId && (React.use(ChildToolCallsContext).get(toolUseId)?.length ?? 0) > 0;
  const hasSubagents = useChatStore((s) =>
    !!toolUseId && (s.bots[botId]?.subagentsByToolUseId[toolUseId]?.length ?? 0) > 0);
  return hasSubagents || hasChildCalls;
}

/** TASK-2367: an async Agent launch returns at once ("Async agent launched
 *  successfully"), so its tool call reads `completed` while the sub-agent is
 *  still working. Container status follows the sub-agent lifecycle: while any
 *  worker under this call is started/running, the card stays pending; a
 *  failed/timed-out worker fails it; a stopped worker interrupts it. */
export function useAgentLifecycleCall(call: ToolActivityCall): ToolActivityCall {
  const botId = useChatPaneBot() ?? "";
  const toolUseId = call.status === "completed" ? call.toolUseId ?? "" : "";
  const background = isBackgroundCommand(call);
  // Only a background command needs its worker's details; every other card
  // re-renders on a lifecycle change, not on each progress event.
  const lifecycle = useChatStore((s) => toolUseId && !background
    ? workerLifecycle(s.bots[botId]?.subagentsByToolUseId[toolUseId] ?? EMPTY_SUBAGENTS) : null);
  const workers = useChatStore((s) => (toolUseId && background
    ? s.bots[botId]?.subagentsByToolUseId[toolUseId] : undefined) ?? EMPTY_SUBAGENTS);
  const turnOver = useChatStore((s) => !!toolUseId && callTurnOver(call, botId, s.turnCompletions));
  return React.useMemo(() => background ? backgroundCommandCall(call, workers, turnOver) : returnedCall(call, lifecycle, turnOver),
    [call, background, workers, lifecycle, turnOver]);
}

/** Renders sub-agent progress inside Agent/Workflow tool cards. Shows each
 *  sub-agent's status, description, last tool name, and final summary. */
/** Exported for reuse by the floating agent dock's tabbed modal (TASK-390):
 *  each modal tab renders this exact body, wrapped in a ChildToolCallsContext
 *  provider, so a docked sub-agent renders identically to its inline card. */
export function AgentSubagentBody({ call, expanded = false, resultFirst = false, defaultDetailOpen = false }: { call: ToolActivityCall; expanded?: boolean; resultFirst?: boolean; defaultDetailOpen?: boolean }) {
  const botId = useChatPaneBot() ?? "";
  const toolUseId = call.toolUseId ?? "";
  const subagents = useChatStore((s) => {
    const bot = s.bots[botId];
    return bot?.subagentsByToolUseId[toolUseId] || EMPTY_SUBAGENTS;
  });
  // The tool cards this sub-agent produced (nested under this card).
  const childrenByParent = React.useContext(ChildToolCallsContext);
  const childCards = toolUseId ? (childrenByParent.get(toolUseId) ?? EMPTY_CHILD_CALLS) : EMPTY_CHILD_CALLS;
  // Nested child tools must honor the global Tool-cards density (Min/Med/Full)
  // like every other card — previously hardcoded to "preview", so "Full" left
  // the sub-agent's tools clipped at the default.
  // Auto (TASK-2834) resolves each child per tool family.
  const { densityFor } = useToolCardDensityResolver();

  // At Min and Med the header and the summary row open the same full view.
  const full = useToolFullView();
  const toggleCard = React.useContext(ToolCardToggleContext);
  const [detailChosen, setDetailChosen] = React.useState(defaultDetailOpen);
  const detailOpen = full || detailChosen;
  const [allChildren, setAllChildren] = React.useState(false);
  const showAllChildren = full || allChildren;
  const hiddenChildCount = showAllChildren ? 0 : Math.max(0, childCards.length - SUBAGENT_CHILD_WINDOW);
  const visibleChildCards = React.useMemo(
    () => (hiddenChildCount > 0 ? childCards.slice(hiddenChildCount) : childCards),
    [childCards, hiddenChildCount],
  );
  // TASK-2110: this sub-agent host is its own response-numbering scope.
  const childResponseScope = React.useMemo(() => buildResponseScope(childCards), [childCards]);

  const response = agentReport(call).text;

  // TASK-2367: inline, each run defaults to a compact live summary; the row
  // reveals the existing detail. The popup (`resultFirst`) always shows detail.
  const summaryCalls = React.useMemo(() => (resultFirst ? NO_CALLS : [call]), [resultFirst, call]);
  const summaryEntry = useAgentGroup(botId, summaryCalls, childrenByParent).entries[0];
  const showDetail = !summaryEntry || detailOpen;

  // The response the sub-agent handed back. Built once so it can render either
  // at the TOP (modal/popup — `resultFirst`, so it sits right under the prompt
  // without scrolling past every tool) or as the closing cap of the inline
  // timeline group (default — TASK-344).
  const returnCard =
    call.status === "completed" ? <AgentReturnCard call={call} expanded={expanded} /> : null;
  // In full chat the turn's AgentReportCard is the inline home of the response.
  // The turn's report only gathers Agent/Workflow spawns; a resuming
  // SendMessage keeps its own closing card.
  const reportOwnsResponse = React.useContext(AgentReportOwnsResponseContext) && call.name !== "SendMessage";

  // A full view shows the whole response once, first, like the popup.
  const returnFirst = resultFirst || (full && !reportOwnsResponse);

  return (
    <div className="space-y-1.5">
      {summaryEntry && (
        <AgentSummaryCard entry={summaryEntry} detailOpen={detailOpen} onToggleDetail={toggleCard ?? (() => setDetailChosen(!detailOpen))} togglesCard={!!toggleCard} />
      )}
      {showDetail && <>
      <ToolResponse call={call}>
        {returnFirst && returnCard ? returnCard : response ? (
          <p className={`${full ? "" : "line-clamp-3"} whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-caption text-white/75`}>{full ? response : response.slice(0, 400)}{!full && response.length > 400 ? "…" : ""}</p>
        ) : undefined}
      </ToolResponse>

      {/* Sub-agent activity */}
      {/* The summary card already shows a lone worker; Workflows keep per-worker rows. */}
      {subagents.length > (summaryEntry ? 1 : 0) && (
        <div className="space-y-1">
          {subagents.map((sa) => (
            <SubagentRow key={sa.taskId} info={sa} interrupted={call.status === "interrupted"} />
          ))}
        </div>
      )}

      {/* Nested tool cards — everything this sub-agent ran, rendered inside its
          own card instead of cluttering the main timeline (TASK-344). The
          bracket is a real frame: the left stroke turns a rounded corner at the
          top and runs across as a header line, so the whole group reads as
          bracketed *under* the Agent init card rather than a detached line
          beside the tools. */}
      {hiddenChildCount > 0 && (
        <button
          type="button"
          onClick={() => setAllChildren(true)}
          className="rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-caption font-medium text-white/55 transition-colors hover:border-white/15 hover:bg-white/[0.06] hover:text-white/75"
        >
          Show {hiddenChildCount} earlier {hiddenChildCount === 1 ? "tool" : "tools"}
        </button>
      )}
      {visibleChildCards.length > 0 && (
        <GroupedToolCards
          items={visibleChildCards}
          getName={(c) => c.name}
          getKey={toolReaderKey}
          getCall={(child) => child}
          responseScope={childResponseScope}
          minimalDivider={(c) => densityFor(c.name) === "minimal"}
          renderCard={(child, followed) => {
            const density = densityFor(child.name);
            return <ClaudeToolCallCard call={child} defaultExpanded={density === "expanded"} groupViewLevel={density} followed={followed} />;
          }}
        />
      )}

      {/* If nothing yet but still pending, show waiting indicator */}
      {subagents.length === 0 && childCards.length === 0 && call.status === "pending" && (
        <div className="flex items-center gap-2 px-1 py-1 text-tool text-white/40">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>Spawning sub-agent…</span>
        </div>
      )}
      </>}

      {/* Closing card (inline default): caps the bracketed group so the timeline
          visibly returns to the main tool calls instead of silently reverting
          after the last nested tool (TASK-344 follow-up). Suppressed when
          `returnFirst` already rendered it at the top. */}
      {showDetail && !returnFirst && !reportOwnsResponse && returnCard}
      {/* TASK-2057: Request/Raw close the body, after child activity and the hand-back. */}
      {showDetail && <ToolBodyFooter args={call.arguments} result={call.result} expanded={expanded} />}
    </div>
  );
}

/** Closing "returned to agent" card for a completed Agent/Workflow sub-agent.
 *  Renders the text the sub-agent returned to its parent (`call.result`) with
 *  a distinct return-arrow header so the end of the sub-agent's run is
 *  unmistakable while scrolling. Falls back to a muted "no output" line so the
 *  cap is present even when the sub-agent returned nothing. */
function AgentReturnCard({ call, expanded = false }: { call: ToolActivityCall; expanded?: boolean }) {
  const result = agentReport(call).text;
  const full = useToolFullView();
  const failed = toolCallFailed(call);
  const accent = failed ? "text-rose-400/70" : "text-emerald-400/70";
  const frame = failed
    ? "border-rose-500/25 bg-rose-500/[0.05]"
    : "border-emerald-500/20 bg-emerald-500/[0.04]";
  return (
    <div className={`rounded-md border px-2.5 py-2 ${frame}`}>
      <div className="mb-1 flex items-center gap-1.5 text-caption font-semibold uppercase tracking-widest text-white/75">
        <CornerUpLeft className={`h-3 w-3 shrink-0 ${accent}`} />
        <span>{failed ? "Sub-agent failed" : "Returned to agent"}</span>
      </div>
      {result ? (
        <div
          className="markdown-body chat-markdown chat-compact overflow-y-auto scrollbar-hide text-caption leading-[1.55] text-white/70"
          style={full ? undefined : { maxHeight: expanded ? "50vh" : "30vh" }}
        >
          <RichMarkdown content={result} />
        </div>
      ) : (
        <span className="text-tool italic text-white/35">no output returned</span>
      )}
    </div>
  );
}

/** Single sub-agent row showing status, description, and progress. */
function SubagentRow({ info, interrupted }: { info: SubagentInfo; interrupted: boolean }) {
  const full = useToolFullView();
  const isInterrupted = info.status === "stopped" || (interrupted && (info.status === "started" || info.status === "running"));
  const isDone = isInterrupted || info.status === "completed" || info.status === "failed";
  const isFailed = info.status === "failed";

  return (
    <div className={`flex items-start gap-2 rounded border px-2 py-1.5 text-tool ${
      isInterrupted ? "border-white/15 bg-white/[0.03]" : isDone
        ? isFailed
          ? "border-rose-500/20 bg-rose-500/[0.05]"
          : "border-emerald-500/15 bg-emerald-500/[0.03]"
        : "border-cyan-400/15 bg-cyan-400/[0.03]"
    }`}>
      {/* Status indicator */}
      <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
        {isInterrupted ? <Minus className="h-2.5 w-2.5 text-white/60" aria-label="Interrupted; outcome unknown" /> : isDone ? (
          isFailed ? (
            <X className="h-2.5 w-2.5 text-rose-400" />
          ) : (
            <Check className="h-2 w-2 text-emerald-400" />
          )
        ) : (
          <Loader2 className="h-3 w-3 animate-spin text-cyan-400/70" />
        )}
      </span>

      <div className="min-w-0 flex-1">
        {/* Description */}
        {info.description && (
          <div className={`${full ? "break-words" : "truncate"} text-white/80`}>{info.description}</div>
        )}

        {/* Last tool / status line */}
        <div className="flex items-center gap-2 text-caption text-white/35">
          {!isDone && info.lastToolName && (
            <span className="truncate">
              <span className="text-white/25">→</span> {info.lastToolName}
            </span>
          )}
          {isDone && info.summary && (
            <span className={`${full ? "" : "line-clamp-2"} text-white/45`}>{info.summary}</span>
          )}
          {info.usage && (
            <span className="ml-auto shrink-0 tabular-nums">
              {info.usage.tool_uses ?? "—"} tools · {info.usage.duration_ms == null ? "—" : `${Math.round(info.usage.duration_ms / 1000)}s`}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

