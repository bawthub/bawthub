"use client";

import React from "react";
import { Check, ChevronDown, ChevronRight, Loader2, Maximize2, Minus, X } from "lucide-react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { displayToolName } from "../toolPresentation";
import { toolDescriptor, toolDetail } from "../toolMeta";
import type { AgentDockEntry } from "./useAgentDock";
import { fmtElapsed, tokenText } from "./FloatingAgentPill";
import { useNow } from "@/lib/useNow";
import SubagentModal from "./SubagentModal";

/** What the agent is doing right now (live) or what it reported (done). */
export function agentActivityLine(entry: Pick<AgentDockEntry, "active" | "subagents" | "children" | "lastTool">): string | null {
  if (!entry.active) {
    const summary = entry.subagents.find((s) => s.summary)?.summary?.trim();
    if (summary) return summary;
  }
  const last: ToolActivityCall | undefined = entry.children[entry.children.length - 1];
  if (last) {
    // TASK-3670: a draft's args are still being written; name only until final.
    const detail = last.argsSeq != null ? "" : toolDescriptor(last) || toolDetail(last);
    return detail ? `${displayToolName(last.name)} · ${detail}` : displayToolName(last.name);
  }
  return entry.lastTool ? displayToolName(entry.lastTool) : null;
}

/** "12 tools · 1 running · 2m 05s · 34k tokens" from the dock's aggregates. */
export function agentStatParts(entry: AgentDockEntry, now: number): string[] {
  const parts = [`${entry.toolCount} ${entry.toolCount === 1 ? "tool" : "tools"}`];
  if (entry.activeWorkers > 0) parts.push(`${entry.activeWorkers} running`);
  // An async launch's own duration is milliseconds; the worker's run is the
  // real elapsed time, so take the longest reported.
  const reported = Math.max(-1, entry.durationMs ?? -1, ...entry.subagents.map((s) => s.usage?.duration_ms ?? -1));
  const elapsed = entry.active ? now - Date.parse(entry.createdAt) : reported >= 0 ? reported : undefined;
  if (elapsed != null && Number.isFinite(elapsed)) parts.push(fmtElapsed(elapsed));
  if (entry.tokens != null) parts.push(`${tokenText(entry.tokens, entry.tokensPartial)} tokens`);
  return parts;
}

function StatusIcon({ entry }: { entry: AgentDockEntry }) {
  if (entry.call.status === "interrupted") return <Minus className="h-3 w-3 text-white/60" aria-label="Interrupted" />;
  if (entry.active) return <Loader2 className="h-3 w-3 animate-spin text-cyan-400/80" aria-label="Running" />;
  if (entry.failed) return <X className="h-3 w-3 text-rose-400" aria-label="Failed" />;
  return <Check className="h-3 w-3 text-emerald-400" aria-label="Complete" />;
}

/** TASK-2367: the default compact view of one sub-agent run. The row toggles the
 *  existing inline detail; the corner button opens the agent viewer popup. */
export function AgentSummaryCard({ entry, detailOpen, onToggleDetail, togglesCard = false }: {
  entry: AgentDockEntry;
  detailOpen: boolean;
  onToggleDetail: () => void;
  /** The row opens and closes the whole tool card it sits in. */
  togglesCard?: boolean;
}) {
  const now = useNow(entry.active);
  const [viewerOpen, setViewerOpen] = React.useState(false);
  const activity = agentActivityLine(entry);
  const tone = entry.active
    ? "border-cyan-400/20 bg-cyan-400/[0.04]"
    : entry.failed ? "border-rose-500/25 bg-rose-500/[0.05]" : "border-white/10 bg-white/[0.03]";
  const Chevron = detailOpen ? ChevronDown : ChevronRight;
  return (
    <div data-agent-summary-card="" data-agent-active={entry.active} className={`flex items-stretch rounded-md border ${tone}`}>
      <button
        type="button"
        data-tool-toggle={togglesCard ? "card" : undefined}
        onClick={onToggleDetail}
        aria-expanded={detailOpen}
        className="flex min-w-0 flex-1 items-start gap-2 px-2 py-1.5 text-left"
      >
        <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center"><StatusIcon entry={entry} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-tool font-medium text-white/85">{entry.title}</span>
          {activity && (
            <span className="block truncate text-caption text-white/50">
              {entry.active && <span className="text-white/30">→ </span>}{activity}
            </span>
          )}
          <span className="block truncate text-caption tabular-nums text-white/40">{agentStatParts(entry, now).join(" · ")}</span>
        </span>
        <Chevron className="mt-0.5 h-3.5 w-3.5 shrink-0 text-white/35" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => setViewerOpen(true)}
        className="flex w-8 shrink-0 items-center justify-center border-l border-white/[0.06] text-white/40 transition-colors hover:bg-white/[0.05] hover:text-white/75"
        title="Open agent viewer"
        aria-label="Open agent viewer"
      >
        <Maximize2 className="h-3 w-3" />
      </button>
      {viewerOpen && <SubagentModal entries={[entry]} initialId={entry.id} onClose={() => setViewerOpen(false)} />}
    </div>
  );
}
