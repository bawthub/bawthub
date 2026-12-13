"use client";

import React from "react";
import ChangedFilesRow from "./ChangedFilesRow";
import ConversationChangedFilesCard from "./ConversationChangedFilesCard";
import { useChangedFilesDock } from "./useChangedFilesDock";
import type { CommitChangedFiles } from "./types";
import type { Message } from "../messageTypes";
import { displayPathForChangedFile } from "./fileTree";
import { calculateChangedFilesDockWidth } from "./dockWidth";
import { useLiveChangedFilesHydration } from "./useLiveChangedFilesHydration";
import { resolveDrawerWidth } from "../reasoning/topDrawerWidth";
import { useChangedFilesVisible } from "./changedFilesVisibility";
import { useAgentDock } from "../agentDock/useAgentDock";
import AgentDockSegment, { agentSegmentVisible } from "../agentDock/AgentDockSegment";

/**
 * TASK-3013: the conversation's changed files live here, outside the
 * transcript, before and after a reply finishes: one header line that never
 * changes height at turn end. Expanding opens an overlay above it; while a turn
 * runs it lists the live files, afterwards the conversation card with Commit
 * all, Other files and View changes.
 *
 * Live changed-files drawer. It is absolutely docked to ChatUI's bottom edge,
 * so neither its collapsed header nor its expanded panel participates in flex
 * layout. Dock mode reuses the final summary component and grows its rows upward
 * over the transcript.
 */
export default function ChangedFilesDock({
  botId,
  userId,
  sessionId,
  messages,
  onCommit,
  bottomOffset,
}: {
  botId: string;
  userId: string;
  sessionId: string | null;
  messages: Message[];
  onCommit?: CommitChangedFiles;
  bottomOffset: number;
}) {
  useLiveChangedFilesHydration(botId);
  const [visible] = useChangedFilesVisible();
  const dock = useChangedFilesDock(botId, userId, sessionId, messages);
  const summary = visible ? dock.summary : null;
  // TASK-3085: sub-agents share this line, on the left, while any is active.
  const agentDock = useAgentDock(botId);
  const showAgents = agentSegmentVisible(agentDock);
  // One panel open at a time: the agent list or the changes panel.
  const [open, setOpen] = React.useState<"agents" | "changes" | null>(null);
  const agentsExpanded = showAgents && open === "agents";
  const setAgentsExpanded = (next: boolean) => setOpen(next ? "agents" : null);
  const conversation = dock.conversation;
  const outerRef = React.useRef<HTMLDivElement | null>(null);
  const availableWidthRef = React.useRef<HTMLDivElement | null>(null);
  // Width of the bot rail overhanging this pane's right edge beside the dock.
  const [railInset, setRailInset] = React.useState(0);
  const dockRef = React.useRef<HTMLDivElement | null>(null);
  const pathMeasureRef = React.useRef<HTMLDivElement | null>(null);
  const [collapsedWidth, setCollapsedWidth] = React.useState<number | null>(null);
  const [panelWidth, setPanelWidth] = React.useState<number | null>(null);
  // With agents on it, the bar sits centered on the composer column below it,
  // inset on both sides so its rounded corners land inside the composer's.
  const [agentBox, setAgentBox] = React.useState<{ left: number; width: number } | null>(null);
  const expanded = open === "changes";
  const setExpanded = (next: boolean) => setOpen(next ? "changes" : null);

  React.useEffect(() => {
    if (!expanded) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || dockRef.current?.contains(target)) return;
      // The card's View changes dialog is portaled to body: clicks in it are inside.
      if (target instanceof Element && target.closest('[aria-modal="true"]')) return;
      setOpen(null);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Escape inside the View changes dialog closes the dialog, not the dock.
      if (event.target instanceof Element && event.target.closest('[aria-modal="true"]')) return;
      setOpen(null);
      // The open panel sits above the header and has its own aria-expanded
      // buttons, so target the header toggle itself.
      dockRef.current?.querySelector<HTMLButtonElement>("[data-changed-files-toggle]")?.focus();
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [expanded]);

  React.useLayoutEffect(() => {
    const available = availableWidthRef.current;
    const dock = dockRef.current;
    const pathMeasure = pathMeasureRef.current;
    if (!available || !dock || (!summary && !showAgents)) return;

    const updateWidth = () => {
      // In split view the fixed bot rail can reach down beside the dock; keep
      // the dock (and Commit all) clear of it. The outer box ignores padding,
      // so this measure does not feed back on itself.
      const outer = outerRef.current?.getBoundingClientRect();
      const rail = document.querySelector("[data-app-bot-rail]")?.getBoundingClientRect();
      const dockTop = dock.getBoundingClientRect().top;
      const nextInset = outer && rail && rail.width > 0
        && rail.bottom > dockTop && rail.left < outer.right && rail.right > outer.left
        ? Math.ceil(outer.right - rail.left + 8)
        : 0;
      setRailInset((current) => current === nextInset ? current : nextInset);
      if (showAgents) {
        const column = outerRef.current?.closest(".chat-history-pane")
          ?.querySelector<HTMLElement>("[data-composer-column]")?.getBoundingClientRect();
        const base = available.getBoundingClientRect();
        const inset = column && column.width > 0 ? Math.min(12, column.width * 0.03) : 0;
        const next = column && column.width > 0
          ? { left: Math.round(column.left - base.left + inset), width: Math.round(column.width - 2 * inset) }
          : null;
        setAgentBox((current) => current?.left === next?.left && current?.width === next?.width ? current : next);
        return;
      }
      const summaryContent = dock.querySelector<HTMLElement>("[data-changed-files-summary]");
      if (!summaryContent) return;
      const widestPath = expanded && pathMeasure
        ? Array.from(pathMeasure.children).reduce(
            (width, child) => Math.max(width, (child as HTMLElement).scrollWidth),
            0,
          )
        : 0;
      // TASK-3188: the bar keeps its collapsed width while open; only the
      // overlay panel above it widens to the longest path.
      const nextWidth = calculateChangedFilesDockWidth(available.clientWidth, summaryContent.scrollWidth, null);
      if (!nextWidth) return;
      setCollapsedWidth((current) => current === nextWidth ? current : nextWidth);
      const nextPanel = expanded
        ? calculateChangedFilesDockWidth(available.clientWidth, summaryContent.scrollWidth, widestPath)
        : null;
      setPanelWidth((current) => current === nextPanel ? current : nextPanel);
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(available);
    observer.observe(dock);
    if (pathMeasure) observer.observe(pathMeasure);
    const rail = document.querySelector("[data-app-bot-rail]");
    if (rail) observer.observe(rail);
    window.addEventListener("resize", updateWidth);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateWidth);
    };
  }, [expanded, summary, showAgents]);

  if (!summary && !showAgents) return null;
  const agentSegment = showAgents ? (
    <AgentDockSegment
      dock={agentDock}
      expanded={agentsExpanded}
      onExpandedChange={setAgentsExpanded}
      panelHost={dockRef}
    />
  ) : null;

  return (
    <div
      ref={outerRef}
      className="pointer-events-none absolute inset-x-0 z-[15] px-2 sm:px-4"
      style={{
        bottom: `${bottomOffset}px`,
        paddingLeft: "calc(var(--app-right-panel-width, 0px) + 0.5rem)",
        paddingRight: railInset
          ? `${railInset}px`
          : "calc(var(--app-right-panel-width, 0px) + 0.5rem)",
      }}
    >
      <div
        ref={availableWidthRef}
        className="relative mx-auto"
        style={{ maxWidth: "var(--chat-content-max-width, 72rem)" }}
      >
        <div
          ref={pathMeasureRef}
          aria-hidden="true"
          className="pointer-events-none absolute invisible whitespace-nowrap font-[family-name:'SF_Mono','Fira_Code','Consolas',monospace] text-caption leading-4"
        >
          {summary?.files.map((entry) => (
            <span key={`${entry.repo_key}:${entry.path}`} className="block w-max pr-12">
              {displayPathForChangedFile(entry)}
            </span>
          ))}
          {summary && Array.from(new Set(summary.files.map((entry) => entry.repo_label?.trim() || entry.repo_key))).map((label) => (
            <span key={`repo:${label}`} className="block w-max pr-12 font-sans text-caption font-semibold uppercase tracking-[0.08em]">
              {label}
            </span>
          ))}
        </div>
        <div
          ref={dockRef}
          className="floating-glass-surface floating-changed-files-dock relative pointer-events-auto mx-auto min-w-0 rounded-t-lg transition-[width] duration-200 ease-out motion-reduce:transition-none"
          style={{
            ...(showAgents && agentBox
              ? { position: "absolute" as const, bottom: 0, left: agentBox.left, width: agentBox.width, margin: 0 }
              : { width: showAgents ? "100%" : resolveDrawerWidth(collapsedWidth), maxWidth: "100%" }),
          }}
        >
          {summary ? <ChangedFilesRow
            leading={agentSegment}
            summary={summary}
            variant="dock"
            expanded={expanded}
            onExpandedChange={setExpanded}
            panelWidth={showAgents ? null : panelWidth}
            panel={!dock.live && onCommit && dock.latestTurn ? (
              <ConversationChangedFilesCard
                currentTurn={dock.latestTurn}
                aggregate={conversation.summary}
                otherTurns={conversation.otherSummary}
                loadingAggregate={conversation.isLoading}
                sessionId={conversation.resolvedSessionId ?? sessionId}
                onCommit={onCommit}
              />
            ) : undefined}
          /> : (
            <div className="@container/header flex min-h-8 min-w-0 items-center overflow-hidden rounded-t-lg bg-white/[0.055]">{agentSegment}</div>
          )}
        </div>
      </div>
    </div>
  );
}
