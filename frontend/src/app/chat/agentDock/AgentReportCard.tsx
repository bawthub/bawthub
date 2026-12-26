"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronUp, Clock3, Coins, Loader2, Maximize2, Minus, Wrench, X } from "lucide-react";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { useAppStore } from "@/lib/useAppStore";
import { fetchCompleteToolResult } from "../activity/toolResultApi";
import { formatDuration } from "../chatTimestamps";
import { agentReport } from "./agentHandBack";
import { ChildToolCallsContext } from "../toolMeta";
import type { ToolActivityCall } from "../activity/agentActivity";
import { useAgentGroup, type AgentDockEntry } from "./useAgentDock";
import { BotChip } from "@/lib/bots/BotChip";
import { useRelayParty } from "../../notifications/InterBotRelay";
import SubagentModal from "./SubagentModal";
import { OUTCOME_TONE, type Outcome } from "../outcomeTone";
import { formatTokens } from "@/lib/format";

/** Reports longer than this start collapsed behind "Show full report". */
const COLLAPSE_CHARS = 700;


function outcomeOf(entry: Pick<AgentDockEntry, "active" | "failed" | "call">): Outcome {
  if (entry.call.status === "interrupted") return "interrupted";
  if (entry.active) return "running";
  return entry.failed ? "failed" : "done";
}

/** Opaque on purpose — a translucent fill over coloured bubbles reads washed out. */
const TONE = OUTCOME_TONE;

function OutcomeIcon({ outcome, className = "h-3.5 w-3.5" }: { outcome: Outcome; className?: string }) {
  const tone = TONE[outcome].icon;
  if (outcome === "running") return <Loader2 className={`${className} animate-spin ${tone}`} aria-label="Running" />;
  if (outcome === "failed") return <X className={`${className} ${tone}`} aria-label="Failed" />;
  if (outcome === "interrupted") return <Minus className={`${className} ${tone}`} aria-label="Interrupted; outcome unknown" />;
  return <Check className={`${className} ${tone}`} aria-label="Completed" />;
}

/** Coloured stat pills (time · tools · tokens) — only the parts that are known. */
function StatPills({ durationMs, tools, tokens, partial = false }: { durationMs?: number; tools: number; tokens: number | null; partial?: boolean }) {
  const pills = [
    { key: "time", Icon: Clock3, text: formatDuration(durationMs), tone: "bg-sky-400/10 text-sky-200 ring-sky-400/25" },
    { key: "tools", Icon: Wrench, text: tools > 0 ? `${tools} ${tools === 1 ? "tool" : "tools"}` : "", tone: "bg-amber-400/10 text-amber-200 ring-amber-400/25" },
    { key: "tok", Icon: Coins, text: tokens != null ? `${partial ? "≥" : ""}${formatTokens(tokens)} tok` : "", tone: "bg-violet-400/10 text-violet-200 ring-violet-400/25" },
  ].filter((p) => p.text);
  if (pills.length === 0) return null;
  return (
    <span className="inline-flex shrink-0 flex-wrap items-center gap-1">
      {pills.map(({ key, Icon, text, tone }) => (
        <span key={key} className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-caption font-semibold tabular-nums ring-1 ${tone}`}>
          <Icon className="h-2.5 w-2.5" strokeWidth={2.5} />
          {text}
        </span>
      ))}
    </span>
  );
}

/** One agent's section: title + stats, then the response it handed back. */
function AgentReportSection({ entry, botId }: { entry: AgentDockEntry; botId: string }) {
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
    <section className="px-3.5 py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ring-1 ${TONE[outcome].disc}`}>
          <OutcomeIcon outcome={outcome} className="h-3 w-3" />
        </span>
        <span className="min-w-0 flex-1 truncate text-label font-semibold text-white/95" title={entry.title}>
          {entry.title}
        </span>
        <StatPills durationMs={entry.durationMs} tools={entry.toolCount} tokens={entry.tokens} partial={entry.tokensPartial} />
      </div>

      {outcome === "running" ? (
        <p className={`mt-2 text-caption ${TONE.running.label}`}>
          Still running{entry.lastTool ? ` · last tool ${entry.lastTool}` : ""}…
        </p>
      ) : text ? (
        <div className="relative mt-2">
          <div
            className={`markdown-body chat-markdown chat-compact break-words [overflow-wrap:anywhere] text-label leading-[1.55] text-white/90 ${
              clamp ? "max-h-64 overflow-hidden" : ""
            }`}
          >
            <RichMarkdown content={text} htmlCards="compact" />
          </div>
          {clamp && (
            <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-slate-950 to-transparent" />
          )}
        </div>
      ) : (
        <p className="mt-2 text-caption italic text-white/55">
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
  const parent = useRelayParty(botId);
  const [inspectId, setInspectId] = useState<string | null>(null);

  if (batch.entries.length === 0 || batch.activeRuns === batch.entries.length) return null;

  const outcomes = batch.entries.map(outcomeOf);
  const overall: Outcome = outcomes.includes("failed") ? "failed"
    : outcomes.includes("running") ? "running"
      : outcomes.includes("interrupted") ? "interrupted" : "done";
  const count = batch.entries.length;
  const finished = count - batch.activeRuns;
  const heading = count === 1 ? "Agent report" : `${count} agent reports`;
  const progress = batch.activeRuns > 0 ? `${finished} of ${count} finished` : "";
  const durations = batch.entries.map((e) => e.durationMs).filter((d): d is number => d != null);
  const wall = count > 1 && batch.activeRuns === 0 && durations.length === count ? Math.max(...durations) : undefined;
  const tone = TONE[overall];

  return (
    <>
      {frame(
        <div data-agent-report className={`w-full min-w-0 overflow-hidden rounded-xl border bg-slate-950 ${tone.rim} ${tone.glow}`}>
          <header className={`flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-white/[0.07] bg-gradient-to-r to-transparent px-3.5 py-2 ${tone.head}`}>
            <BotChip name={parent.name} palette={parent.palette} avatar={parent.bot?.avatar}
              avatarRender={parent.bot?.avatar_render} avatarVariant="rail" variant="plain" uppercase={false} size="sm" />
            <span className={`inline-flex items-center gap-1.5 text-caption font-bold uppercase tracking-[0.14em] ${tone.label}`}>
              <OutcomeIcon outcome={overall} />
              {heading}
            </span>
            {progress && <span className={`text-caption font-medium tabular-nums ${tone.label}`}>· {progress}</span>}
            <span className="min-w-0 flex-1" />
            {count > 1 && <StatPills durationMs={wall} tools={batch.totalTools} tokens={batch.totalTokens} partial={batch.totalTokensPartial} />}
            <button
              type="button"
              onClick={() => setInspectId(batch.entries[0]?.id ?? null)}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/[0.06] px-2 py-0.5 text-caption font-semibold text-white/75 ring-1 ring-white/15 hover:bg-white/[0.12] hover:text-white"
              title="Open the full agent inspector"
            >
              <Maximize2 className="h-3 w-3" /> Inspect
            </button>
          </header>
          <div className="divide-y divide-white/[0.07]">
            {batch.entries.map((entry) => (
              <AgentReportSection key={entry.id} entry={entry} botId={botId} />
            ))}
          </div>
        </div>,
      )}
      {inspectId != null && (
        <SubagentModal entries={batch.entries} initialId={inspectId} onClose={() => setInspectId(null)} />
      )}
    </>
  );
}
