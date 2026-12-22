"use client";

import { useRef, useState } from "react";
import AgentDockSegment, { agentSegmentVisible } from "./AgentDockSegment";
import { useAgentDock } from "./useAgentDock";

/**
 * TASK-3775: while reading history the navigation bar takes the dock's place,
 * so running agents float on a thin line just above it. At the latest message
 * they sit in the dock itself (ChangedFilesDock).
 */
export default function AgentHistoryLine({ botId, bottomOffset }: { botId: string; bottomOffset: number }) {
  const dock = useAgentDock(botId);
  const [open, setOpen] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);
  if (!agentSegmentVisible(dock)) return null;
  return (
    <div
      className="pointer-events-none absolute inset-x-0 z-[15]"
      style={{
        bottom: `${bottomOffset}px`,
        paddingInline: "calc(var(--app-right-panel-width, 0px) + 0.5rem)",
      }}
    >
      <div className="mx-auto max-w-3xl px-3">
        <div ref={hostRef} className="floating-glass-surface floating-changed-files-dock pointer-events-auto relative flex h-8 min-w-0 rounded-t-lg [--dock-panel-lift:2rem]">
          <AgentDockSegment dock={dock} expanded={open} onExpandedChange={setOpen} panelHost={hostRef} />
        </div>
      </div>
    </div>
  );
}
