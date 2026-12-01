"use client";

import React from "react";
import ChangedFilesRow from "./ChangedFilesRow";
import { aggregateLiveChangedFiles } from "./liveChangedFiles";
import { displayPathForChangedFile } from "./fileTree";
import { calculateChangedFilesDockWidth } from "./dockWidth";
import { useChatStore } from "../useChatStore";
import { useLiveChangedFilesHydration } from "./useLiveChangedFilesHydration";
import { resolveDrawerWidth } from "../reasoning/topDrawerWidth";
import { useChangedFilesVisible } from "./changedFilesVisibility";

/**
 * Live changed-files drawer. It is absolutely docked to ChatUI's bottom edge,
 * so neither its collapsed header nor its expanded panel participates in flex
 * layout. Dock mode reuses the final summary component and grows its rows upward
 * over the transcript.
 */
export default function ChangedFilesDock({
  botId,
  bottomOffset,
}: {
  botId: string;
  bottomOffset: number;
}) {
  useLiveChangedFilesHydration(botId);
  const [visible] = useChangedFilesVisible();
  const turns = useChatStore((state) => state.liveChangedFilesByBot?.[botId]);
  const summary = React.useMemo(() => aggregateLiveChangedFiles(turns), [turns]);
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
      setExpanded(false);
    };

    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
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
          />
        </div>
      </div>
    </div>
  );
}
