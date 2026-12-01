import React from "react";
import { TOOL_BODY_PADDING } from "./toolCardSpacing";

/** Shared disclosure shell; active previews budget input lines, not the whole body. */
export default function ToolCardBodyFrame({ expanded, autoPreview, activePreview = false, containerStyle, onExpand, children }: {
  expanded: boolean;
  autoPreview: boolean;
  activePreview?: boolean;
  containerStyle?: React.CSSProperties;
  onExpand: () => void;
  children: React.ReactNode;
}) {
  const border = containerStyle ? "" : "border-t border-slate-500/25";
  // Active content paints its own full-width surface and owns its inner padding.
  const padding = activePreview ? "" : TOOL_BODY_PADDING;
  if (expanded) return (
    <div className={`tool-card-body ${padding} ${border}`} style={containerStyle}>
      {children}
    </div>
  );
  return (
    <div
      className={`tool-card-body ${padding} overflow-hidden cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${activePreview ? "" : autoPreview ? "max-h-[96px]" : "max-h-[160px]"} ${autoPreview ? "tool-auto-preview" : ""} ${border}`}
      // Completed previews can contain large diffs; contain their layout/paint to
      // the clamp. TASK-2052: not content-visibility:auto, which iOS WebKit can
      // leave unpainted (a blank card) while a busy stream starves rendering.
      style={activePreview ? containerStyle : { contain: "layout paint", ...containerStyle }}
      onClick={onExpand}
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
