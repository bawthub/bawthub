import React from "react";
import { TOOL_BODY_PADDING } from "./toolCardSpacing";

/**
 * Shared disclosure shell. Min's delayed preview of an active card budgets its
 * own input lines; every other collapsed body sits in the fixed clamp. A
 * running card (`tail`) pins the latest content to the clamp's bottom edge, so
 * a call too short to open itself grows only up to the clamp and keeps that
 * height on completion.
 */
export default function ToolCardBodyFrame({ expanded, autoPreview, activePreview = false, tail = false, fullClamp = false, fades = false, containerStyle, onExpand, children }: {
  expanded: boolean;
  autoPreview: boolean;
  activePreview?: boolean;
  tail?: boolean;
  /** Always the clamp's full height, for a card folded before its result is in. */
  fullClamp?: boolean;
  /** Fade in on mount: a new card, or a body opened after its card appeared. */
  fades?: boolean;
  containerStyle?: React.CSSProperties;
  onExpand: () => void;
  children: React.ReactNode;
}) {
  const border = containerStyle ? "" : "border-t border-slate-500/25";
  // Active content paints its own full-width surface and owns its inner padding.
  const padding = activePreview ? "" : TOOL_BODY_PADDING;
  if (expanded) return (
    <div data-body-fades={fades || undefined} className={`tool-card-body ${padding} ${border}`} style={containerStyle}>
      {children}
    </div>
  );
  return (
    <div
      data-body-fades={fades || undefined}
      className={`tool-card-body ${padding} overflow-hidden cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${autoPreview && fullClamp ? "h-[96px]" : activePreview && autoPreview ? "" : autoPreview ? "max-h-[96px]" : fullClamp ? "h-[160px]" : "max-h-[160px]"} ${autoPreview ? "tool-auto-preview" : ""} ${tail ? "flex flex-col justify-end" : ""} ${border}`}
      // Completed previews can contain large diffs; contain their layout/paint to
      // the clamp. TASK-2052: not content-visibility:auto, which iOS WebKit can
      // leave unpainted (a blank card) while a busy stream starves rendering.
      style={activePreview ? containerStyle : { contain: "layout paint", ...containerStyle }}
      onClick={onExpand}
      data-tool-toggle="card"
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onExpand();
        }
      }}
      aria-label="Expand tool call"
    >
      {children}
    </div>
  );
}
