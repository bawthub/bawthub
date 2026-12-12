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
  const summary = dock.summary;
  const conversation = dock.conversation;
  const availableWidthRef = React.useRef<HTMLDivElement | null>(null);
  const dockRef = React.useRef<HTMLDivElement | null>(null);
  const pathMeasureRef = React.useRef<HTMLDivElement | null>(null);
  const [collapsedWidth, setCollapsedWidth] = React.useState<number | null>(null);
  const [expanded, setExpanded] = React.useState(false);

  React.useEffect(() => {
    if (!expanded) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || dockRef.current?.contains(target)) return;
      // The card's View changes dialog is portaled to body: clicks in it are inside.
      if (target instanceof Element && target.closest('[aria-modal="true"]')) return;
      setExpanded(false);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Escape inside the View changes dialog closes the dialog, not the dock.
      if (event.target instanceof Element && event.target.closest('[aria-modal="true"]')) return;
      setExpanded(false);
      dockRef.current?.querySelector<HTMLButtonElement>("button[aria-expanded]")?.focus();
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
    if (!available || !dock || !summary || !visible) return;

    const updateWidth = () => {
      const summaryContent = dock.querySelector<HTMLElement>("[data-changed-files-summary]");
      if (!summaryContent) return;
      const widestPath = expanded && pathMeasure
        ? Array.from(pathMeasure.children).reduce(
            (width, child) => Math.max(width, (child as HTMLElement).scrollWidth),
            0,
          )
        : 0;
      const nextWidth = calculateChangedFilesDockWidth(
        available.clientWidth,
        summaryContent.scrollWidth,
        expanded ? widestPath : null,
      );
      if (!nextWidth) return;
      setCollapsedWidth((current) => current === nextWidth ? current : nextWidth);
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(available);
    observer.observe(dock);
    if (pathMeasure) observer.observe(pathMeasure);
    return () => observer.disconnect();
  }, [expanded, summary, visible]);

  if (!summary || !visible) return null;

  return (
    <div
      className="pointer-events-none absolute inset-x-0 z-[15] px-2 sm:px-4"
      style={{
        bottom: `${bottomOffset}px`,
        paddingLeft: "calc(var(--app-right-panel-width, 0px) + 0.5rem)",
        paddingRight: "calc(var(--app-right-panel-width, 0px) + 0.5rem)",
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
          {summary.files.map((entry) => (
            <span key={`${entry.repo_key}:${entry.path}`} className="block w-max pr-12">
              {displayPathForChangedFile(entry)}
            </span>
          ))}
          {Array.from(new Set(summary.files.map((entry) => entry.repo_label?.trim() || entry.repo_key))).map((label) => (
            <span key={`repo:${label}`} className="block w-max pr-12 font-sans text-caption font-semibold uppercase tracking-[0.08em]">
              {label}
            </span>
          ))}
        </div>
        <div
          ref={dockRef}
          className="floating-glass-surface floating-changed-files-dock relative pointer-events-auto mx-auto min-w-0 rounded-t-lg transition-[width] duration-200 ease-out motion-reduce:transition-none"
          style={{
            width: resolveDrawerWidth(collapsedWidth),
            maxWidth: "100%",
          }}
        >
          <ChangedFilesRow
            summary={summary}
            variant="dock"
            expanded={expanded}
            onExpandedChange={setExpanded}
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
          />
        </div>
      </div>
    </div>
  );
}
