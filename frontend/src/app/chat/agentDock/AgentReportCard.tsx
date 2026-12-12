"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Loader2, Maximize2 } from "lucide-react";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { useAppStore } from "../../useAppStore";
import { fetchCompleteToolResult } from "../activity/toolResultApi";
import { agentReport } from "./agentHandBack";
import { ChildToolCallsContext } from "../toolMeta";
import type { ToolActivityCall } from "../activity/agentActivity";
import { useAgentGroup, type AgentDockEntry } from "./useAgentDock";
import SubagentModal from "./SubagentModal";
import { OUTCOME_TONE, type Outcome } from "../outcomeTone";

/** Reports longer than this start collapsed behind "Show full report". */
const COLLAPSE_CHARS = 700;


function outcomeOf(entry: Pick<AgentDockEntry, "active" | "failed" | "call">): Outcome {
  if (entry.call.status === "interrupted") return "interrupted";
  if (entry.active) return "running";
  return entry.failed ? "failed" : "done";
}

/** Opaque on purpose — a translucent fill over coloured bubbles reads washed out. */
const TONE = OUTCOME_TONE;

/** One agent's section: title + stats, then the response it handed back. */
function AgentReportSection({ entry, botId, multi }: { entry: AgentDockEntry; botId: string; multi: boolean }) {
  const outcome = outcomeOf(entry);
  const preview = agentReport(entry.call);
  const recordId = entry.call.resultMeta?.recordId;
  const userId = useAppStore((s) => s.selectedUser);
  const [open, setOpen] = useState(false);

  // The stored result is a bounded preview; expanding a truncated report
  // fetches the complete payload once (immutable — never refetched).
  const full = useQuery({
    queryKey: ["agent-report-full", recordId, botId, userId],
    queryFn: ({ signal }) => fetchCompleteToolResult(recordId!, botId, userId!, signal),
    enabled: open && preview.truncated && recordId != null && !!botId && !!userId,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const fullText = full.data != null ? agentReport({ result: full.data, resultMeta: undefined }).text : null;
  const text = (open && fullText) || preview.text;
  const collapsible = preview.truncated || preview.text.length > COLLAPSE_CHARS;
  const clamp = collapsible && !open;

  return (
    <section className="py-1">
      {multi && <p className="text-caption text-white/55">{entry.title}</p>}
      {outcome === "running" ? (
        <p className={`text-caption ${TONE.running.label}`}>
          Still running{entry.lastTool ? ` · last tool ${entry.lastTool}` : ""}…
        </p>
      ) : text ? (
        <div className="relative">
          <div
            className={`markdown-body chat-markdown chat-compact break-words [overflow-wrap:anywhere] text-label leading-[1.55] text-white/90 ${
              clamp ? "max-h-64 overflow-hidden" : ""
            }`}
          >
            <RichMarkdown content={text} htmlCards="compact" />
          </div>
          {clamp && (
            <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[var(--chat-bg,#0b0f14)] to-transparent" />
          )}
        </div>
      ) : (
        <p className="text-caption italic text-white/55">
          {outcome === "interrupted" ? "Interrupted before it reported back." : "No report returned."}
        </p>
      )}

      {collapsible && outcome !== "running" && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className={`inline-flex items-center gap-1 font-semibold ${TONE[outcome].label} hover:text-white`}
          >
            {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            {open ? "Collapse report" : "Show full report"}
          </button>
          {open && preview.truncated && full.isFetching && (
            <span className="inline-flex items-center gap-1 text-white/45">
              <Loader2 className="h-3 w-3 animate-spin" /> Loading full report…
            </span>
          )}
          {open && preview.truncated && (full.isError || recordId == null || !userId) && (
            <span className="text-amber-200/80">Showing the stored preview; the full report is unavailable.</span>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Completion report for one group of sub-agents, rendered at its own slot in
 * the turn timeline (turn model `agentReport` item) so the parent keeps
 * streaming BELOW it. Appears once any agent in the group finishes — the live
 * FloatingAgentPill owns the all-running window — and fills in as the rest
 * report back. This is the inline home of each agent's response; the Agent
 * card above it holds the prompt and tool trace.
 */
export default function AgentReportCard({
  botId,
  calls,
  frame,
}: {
  botId: string;
  /** The group's spawning Agent/Workflow/Task calls (turn model item). */
  calls: ToolActivityCall[];
  /** Wraps the card (gutter row) only when there is something to show. */
  frame: (card: React.ReactNode) => React.ReactNode;
}) {
  const batch = useAgentGroup(botId, calls, React.useContext(ChildToolCallsContext));
  const [inspectId, setInspectId] = useState<string | null>(null);

  if (batch.entries.length === 0 || batch.activeRuns === batch.entries.length) return null;

  const count = batch.entries.length;
  const finished = count - batch.activeRuns;
  const progress = batch.activeRuns > 0 ? `${finished} of ${count} finished` : "";

  return (
    <>
      {frame(
        <div data-agent-report className="w-full min-w-0 pl-[14px]">
          {batch.entries.map((entry) => (
            <AgentReportSection key={entry.id} entry={entry} botId={botId} multi={count > 1} />
          ))}
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-caption text-white/45">
            {progress && <span className="tabular-nums">{progress}</span>}
            <button
              type="button"
              onClick={() => setInspectId(batch.entries[0]?.id ?? null)}
              className="inline-flex items-center gap-1 hover:text-white/85"
              title="Open the full agent inspector"
            >
              <Maximize2 className="h-3 w-3" /> Inspect
            </button>
          </div>
        </div>,
      )}
      {inspectId != null && (
        <SubagentModal entries={batch.entries} initialId={inspectId} onClose={() => setInspectId(null)} />
      )}
    </>
  );
}
