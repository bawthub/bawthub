"use client";

import React from "react";
import { PopupShell } from "@/lib/ui";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { X } from "lucide-react";
import { type ToolActivityCall } from "./activity/agentActivity";
import ToolCallStatus from "./ToolCallStatus";
import { ToolCardHeaderMeta, ToolCardHeaderSummary, ToolCardPathLine } from "./ToolCardHeaderInfo";
import { displayToolName } from "./toolPresentation";
import { getToolMeta } from "./toolRegistry";
import ToolCardCopyButton from "./toolResults/ToolCardCopyButton";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import { TOOL_CHIP_BG, toolChipColorStyle } from "@/lib/toolChipColors";

/* ─── Types ──────────────────────────────────────────── */

interface ToolCallFullscreenModalProps {
  call: ToolActivityCall;
  onClose: () => void;
  /** The body content to render fullscreen */
  children: React.ReactNode;
}

/* ─── Modal ──────────────────────────────────────────── */

export default function ToolCallFullscreenModal({
  call,
  onClose,
  children,
}: ToolCallFullscreenModalProps) {
  useBackClosesViewer();
  // The modal is portaled to document.body, so it can't inherit `--tool-fs`
  // from the card root — set it here too so fullscreen body text honors the
  // "Bubbles" size setting.
  const bubbleSize = useChatBubbleSizeClasses();
  // Same registry as the card header (TASK-1984).
  const meta = getToolMeta(String(call.name || "tool"));
  const Icon = meta.icon;
  const toolName = displayToolName(String(call.name || "tool"));

  return (
    <PopupShell onClose={onClose} label={`${toolName} call`}
      overlayClassName="bg-black/85 backdrop-blur-xl"
      panelClassName="bg-slate-950/95 sm:rounded-none sm:border-0" presentation="fullscreen"
      style={{ "--tool-fs": bubbleSize.toolText, "--tool-header-fs": bubbleSize.toolHeaderText } as React.CSSProperties}
      dataAttribute="tool-call">
      {/* TASK-2085: same header content as the inline card — chip, summary,
          duration / timestamp / result size — under the same container rule. */}
      <div className="@container/tool-card flex min-w-0 shrink-0 items-center gap-2 border-b border-white/[0.08] bg-slate-900/95 px-3 py-2 sm:gap-3 sm:px-4 sm:py-2.5">
        <ToolCallStatus call={call} />

        {/* TASK-1999: same saved chip colors (text and fill) as the chat card. */}
        <span
          data-tool-chip
          style={{ ...toolChipColorStyle(meta.family), backgroundColor: TOOL_CHIP_BG }}
          className={`mr-1 inline-flex min-w-0 max-w-[calc(45%-0.25rem)] shrink-0 items-center gap-1.5 truncate rounded-[6px] px-2.5 py-1 text-tool-header font-semibold ${meta.tintBg} ${meta.tintText}`}
        >
          <Icon className="h-3 w-3 shrink-0" />
          <span className="truncate" title={toolName}>{toolName}</span>
        </span>

        <ToolCardHeaderSummary call={call} />
        <ToolCardHeaderMeta call={call}>
          <ToolCardCopyButton call={call} />
        </ToolCardHeaderMeta>

        <button
          type="button"
          onClick={onClose}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/40 transition-colors hover:bg-white/[0.08] hover:text-white/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
          aria-label="Close fullscreen"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      {/* TASK-2907: own container so the path line follows the same 32rem rule. */}
      <div className="@container/tool-card shrink-0 bg-slate-900/95">
        <ToolCardPathLine call={call} className="border-b border-white/[0.08] px-3 py-1.5" />
      </div>

      <style>{`
        .tool-fullscreen pre { max-height: none !important; }
      `}</style>

      <div className="flex-1 overflow-auto p-4 sm:p-6 tool-fullscreen">
        <div className="mx-auto max-w-6xl">
          {children}
        </div>
      </div>
    </PopupShell>
  );
}
