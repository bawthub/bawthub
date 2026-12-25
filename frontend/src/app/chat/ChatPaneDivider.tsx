"use client";

import type { ChatSplitState } from "./chatSplit";

/** The divider between two chat panes. */
export function ChatPaneDivider({ index, split }: { index: number; split: ChatSplitState }) {
  const { orientation, sizes, dragging, dividerProps } = split;
  const columns = orientation === "columns";
  return (
    <div
      {...dividerProps(index)}
      role="separator"
      aria-orientation={columns ? "vertical" : "horizontal"}
      aria-label="Resize chat panes"
      aria-valuenow={Math.round(sizes.slice(0, index + 1).reduce((a, b) => a + b, 0))}
      className={`group relative z-30 flex shrink-0 items-stretch ${
        columns ? "w-1.5 cursor-col-resize" : "h-1.5 cursor-row-resize"
      } ${dragging === index ? "bg-cyan-500/40" : "bg-white/5 hover:bg-cyan-500/25"}`}
      style={{ touchAction: "none" }}
    >
      <div
        className={`pointer-events-none absolute [@media(pointer:coarse)]:pointer-events-auto ${
          columns ? "inset-y-0 left-1/2 w-8 -translate-x-1/2" : "inset-x-0 top-1/2 h-8 -translate-y-1/2"
        }`}
        aria-hidden="true"
      />
    </div>
  );
}
