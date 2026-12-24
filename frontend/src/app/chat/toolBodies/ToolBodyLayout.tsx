"use client";
import React, { useState, useCallback, useContext, createContext, useRef } from "react";
import { FileCode } from "lucide-react";
import { PathDetail } from "@/app/_components/PathDetail";
import { useContainerMinWidth } from "../useContainerMinWidth";
import { TOOL_SPLIT_PANE_MIN_WIDTH } from "../toolLayout";

export const MONO =
  "font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]";

// Shared translucent panel background for tool-result blocks (command, read,
// etc.). Near-black with a faint navy lift so it sits just above the page
// without reading as a "colored" panel. Per-tool identity comes from the
// block's border color, not this fill. Keep this filter-free: nested backdrop
// filters make Chromium recompose every pane when live tool content updates,
// reproducing the all-card flash fixed for outer shells in TASK-863.
export const BLOCK_BG = "tool-pane bg-slate-950/60";
/** Height cap of a command or draft in an opened card. The text scrolls inside,
 *  so a long one keeps the card's header and result on screen, and the card
 *  stays the same size when the finished view replaces the live one. */
export const OPEN_TEXT_MAX_H = "max-h-[min(50dvh,26rem)]";
/** The same height as a plain length, for a pane that shares it with other rows. */
export const OPEN_TEXT_HEIGHT = "min(50dvh, 26rem)";
/* Per-card wrap preference, shared by inline and fullscreen bodies. */
export const WrapContext = createContext(true);

// The wrap decision has two halves: the container's horizontal-overflow rule and
// the text's whitespace rule. These helpers are the SINGLE source of truth for
// both — every wrappable surface (WrapPre, the Bash command block) composes from
// them so the two never drift. Wrap ON soft-wraps (break anywhere) at EVERY width
// — a toggle the user flips must actually wrap on a phone, not only on md+.
export const wrapOverflowClass = (wrap: boolean) => (wrap ? "overflow-x-hidden" : "overflow-x-auto");
export const wrapWhitespaceClass = (wrap: boolean) =>
  wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre";

// A shell command (TASK-3965): from md up it always wraps, whatever the wrap value
// (TASK-2009). On a phone it follows the card's wrap value like output does, so a
// long command scrolls sideways in its pane instead of filling the screen.
export const commandOverflowClass = (wrap: boolean) =>
  wrap ? wrapOverflowClass(true) : "overflow-x-auto overscroll-x-contain md:overflow-x-hidden";
export const commandWhitespaceClass = (wrap: boolean) =>
  wrap ? wrapWhitespaceClass(true) : "whitespace-pre md:whitespace-pre-wrap md:[overflow-wrap:anywhere]";

const PRE_WRAP = `${wrapOverflowClass(true)} ${wrapWhitespaceClass(true)}`;
const PRE_NOWRAP = `${wrapOverflowClass(false)} ${wrapWhitespaceClass(false)}`;

/** A `<pre>` whose wrap/scroll behavior follows the card's WrapContext. Centralizes
 *  the wrap class so individual bodies only specify their padding/typography.
 *  Pass an explicit `wrap` to override the context — e.g. an error sentence,
 *  which always wraps regardless of the card's output toggle. */
export function WrapPre({
  className = "",
  style,
  children,
  wrap: wrapOverride,
  preRef,
}: {
  preRef?: React.Ref<HTMLPreElement>;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
  wrap?: boolean;
}) {
  const ctxWrap = useContext(WrapContext);
  const wrap = wrapOverride ?? ctxWrap;
  return (
    <pre ref={preRef} className={`${wrap ? PRE_WRAP : PRE_NOWRAP} ${className}`} style={style}>
      {children}
    </pre>
  );
}

/** Caption for one split pane: an uppercase label and optional status text.
 *  Shared by Bash's Command/Output and the generic Request/Response captions
 *  so every pane reads the same. Copying is the card header's one button
 *  (TASK-3199). */
export const PANE_LABEL_CLASS = "shrink-0 text-caption font-medium uppercase tracking-widest text-white/65";
export function PaneLabel({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-5 min-w-0 items-center gap-1" data-tool-pane-label={title.toLowerCase()}>
      <span className={PANE_LABEL_CLASS}>{title}</span>
      {children}
    </div>
  );
}

/* ─── Responsive split pane ───────────────────────────────────────────────── */

/** Draggable divider used only while a ResponsiveSplitPane is actually wide. */
function SplitPaneHandle({
  containerRef,
  onRatioChange,
  onReset,
  initialRatio,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  onRatioChange: (ratio: number) => void;
  onReset: () => void;
  initialRatio: number;
}) {
  const dragging = useRef(false);
  const startX = useRef(0);
  const startRatio = useRef(initialRatio);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    dragging.current = true;
    startX.current = e.clientX;
    startRatio.current = initialRatio;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }, [containerRef, initialRatio]);

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (!dragging.current) return;
    const container = containerRef.current;
    if (!container) return;
    const containerWidth = container.getBoundingClientRect().width;
    if (containerWidth < 1) return;
    const dx = e.clientX - startX.current;
    const newRatio = Math.max(0.15, Math.min(0.85, startRatio.current + dx / containerWidth));
    container.style.gridTemplateColumns = splitGridColumns(newRatio);
  }, [containerRef]);

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    if (!dragging.current) return;
    dragging.current = false;
    const container = containerRef.current;
    if (!container) return;
    const containerWidth = container.getBoundingClientRect().width;
    if (containerWidth < 1) return;
    const dx = e.clientX - startX.current;
    onRatioChange(Math.max(0.15, Math.min(0.85, startRatio.current + dx / containerWidth)));
  }, [containerRef, onRatioChange]);

  return (
    <div
      className="flex w-1.5 shrink-0 -mx-0.5 cursor-col-resize select-none items-center justify-center group/handle z-10"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onReset}
      title="Drag to resize • double-click to reset"
    >
      <div className="h-8 w-[3px] rounded-full bg-white/[0.08] transition-colors group-hover/handle:bg-cyan-400/40 group-active/handle:bg-cyan-400/60" />
    </div>
  );
}

function splitGridColumns(leftRatio: number) {
  const rightRatio = +(1 - leftRatio).toFixed(4);
  return `minmax(0,${leftRatio.toFixed(4)}fr) auto minmax(0,${rightRatio}fr)`;
}

/**
 * Single owner for every internal tool-card split. It measures its own rendered
 * width, stacks below the shared tool breakpoint, and owns drag/reset behavior.
 * Callers only provide pane content; they cannot accidentally reintroduce a
 * viewport media query or forget to hide the divider in stacked mode.
 */
export function ResponsiveSplitPane({
  left,
  right,
  leftLabel,
  rightLabel,
  stackedFooter,
  split = true,
}: {
  split?: boolean;
  left: (wide: boolean) => React.ReactNode;
  right: (wide: boolean) => React.ReactNode;
  /** Stacked mode only: rendered after the right pane (TASK-2057: Bash's raw
   *  Request row, below its output). */
  stackedFooter?: React.ReactNode;
  /** Optional captions above a pane. Wide mode puts them in one shared row so
   *  both pane boxes start (and, being stretched, end) on the same lines even
   *  when only one side is labelled; stacked mode keeps each caption directly
   *  above its own pane. */
  leftLabel?: React.ReactNode | ((wide: boolean) => React.ReactNode);
  rightLabel?: React.ReactNode | ((wide: boolean) => React.ReactNode);
}) {
  const [userRatio, setUserRatio] = useState<number | null>(null);
  const splitRatio = userRatio ?? 0.5;
  const [containerRef, fitsSplit] = useContainerMinWidth<HTMLDivElement>(TOOL_SPLIT_PANE_MIN_WIDTH);
  const isWide = split && fitsSplit;
  const resetRatio = useCallback(() => setUserRatio(null), []);
  // A function label lets a pane caption itself differently per layout (Bash
  // captions its command only in the shared wide row).
  const leftCaption = typeof leftLabel === "function" ? leftLabel(isWide) : leftLabel;
  const rightCaption = typeof rightLabel === "function" ? rightLabel(isWide) : rightLabel;
  const hasLabels = leftCaption != null || rightCaption != null;
  // Wide: row 1 holds the captions (only when some exist), row 2 the panes, so
  // both pane boxes share one stretched row. The element tree is identical in
  // both modes (only styles change) so crossing the breakpoint never remounts
  // pane content or resets reader state inside it.
  const paneRow = hasLabels ? 2 : 1;
  const at = (gridColumn: number | string, gridRow: number | string) =>
    isWide ? { gridColumn, gridRow } : undefined;

  return (
    <div
      ref={containerRef}
      className={isWide ? "grid" : "space-y-0.5"}
      data-split-pane-wide={isWide ? "1" : undefined}
      style={isWide ? {
        gridTemplateColumns: splitGridColumns(splitRatio),
        gridTemplateRows: hasLabels ? "auto 1fr" : undefined,
        rowGap: hasLabels ? "0.125rem" : undefined,
      } : undefined}
    >
      {leftCaption != null && <div className="min-w-0" style={at(1, 1)}>{leftCaption}</div>}
      <div className="min-w-0" data-split-pane="left" style={at(1, paneRow)}>{left(isWide)}</div>
      {rightCaption != null && <div className="min-w-0" style={at(3, 1)}>{rightCaption}</div>}
      {isWide && (
        <div className="flex" style={at(2, hasLabels ? "1 / span 2" : 1)}>
          <SplitPaneHandle
            containerRef={containerRef}
            onRatioChange={setUserRatio}
            onReset={resetRatio}
            initialRatio={splitRatio}
          />
        </div>
      )}
      <div className="min-w-0" data-split-pane="right" style={at(3, paneRow)}>{right(isWide)}</div>
      {!isWide && stackedFooter != null && <div className="min-w-0" data-split-pane="footer">{stackedFooter}</div>}
    </div>
  );
}
/* ─── Shared UI pieces ────────────────────────────────── */

export function FilePath({ path, inline, suffix }: { path: string; inline?: boolean; suffix?: string }) {
  return (
    <span className={`${inline ? "inline-flex" : "flex"} items-center gap-1.5 min-w-0`}>
      <FileCode className="h-3 w-3 text-white/75 shrink-0" />
      <PathDetail path={path} suffix={suffix} className={`text-tool text-white/70 ${MONO}`} />
    </span>
  );
}
