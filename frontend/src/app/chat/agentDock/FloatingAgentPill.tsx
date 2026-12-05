"use client";

import React, { useEffect, useState } from "react";
import { formatDuration } from "../chatTimestamps";
import { Zap, ChevronDown, ChevronUp, Loader2, Check, X, Minus, Clock } from "lucide-react";
import { useAgentDock, type AgentDockEntry, type AgentDockState, type AgentWorker } from "./useAgentDock";
import SubagentModal from "./SubagentModal";
import { fmtTokens } from "../usage/contextUsage";

/** Live clock that ticks every second, but only while `enabled`. */
export function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [enabled]);
  return now;
}

/** Live ticker: whole seconds, otherwise the shared chat format ("1m 05s", "1h 15m"). */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : formatDuration(s * 1000);
}

/** One labelled metric chip in the dock's stat strip. */
function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col items-center leading-tight">
      <span className="tabular-nums text-caption font-semibold text-white/85">{value}</span>
      <span className="text-caption uppercase tracking-wide text-white/35">{label}</span>
    </div>
  );
}

/** "6 agents running · 1 queued" — counts actual workers, not spawning calls. */
export function runningLabel(dock: Pick<AgentDockState, "activeCount" | "queuedCount">): string {
  const parts = [];
  if (dock.activeCount > 0 || dock.queuedCount === 0) {
    parts.push(`${dock.activeCount} ${dock.activeCount === 1 ? "agent" : "agents"} running`);
  }
  if (dock.queuedCount > 0) parts.push(`${dock.queuedCount} queued`);
  return parts.join(" · ");
}

/** Measured tokens: "—" unknown, "≥X" measured lower bound, "X" complete. */
export function tokenText(tokens: number | null, partial: boolean): string {
  return tokens == null ? "—" : `${partial ? "≥" : ""}${fmtTokens(tokens)}`;
}

const WORKER_STATUS: Record<AgentWorker["status"], string> = {
  queued: "queued", started: "starting", running: "running", completed: "done",
  failed: "failed", stopped: "stopped", timed_out: "timed out", interrupted: "interrupted",
};

function WorkerIcon({ status }: { status: AgentWorker["status"] }) {
  if (status === "queued") return <Clock className="h-3 w-3 text-white/45" aria-hidden="true" />;
  if (status === "started" || status === "running") return <Loader2 className="h-3 w-3 animate-spin text-cyan-400/70" aria-hidden="true" />;
  if (status === "completed") return <Check className="h-2.5 w-2.5 text-emerald-400" aria-hidden="true" />;
  if (status === "stopped" || status === "interrupted") return <Minus className="h-2.5 w-2.5 text-white/60" aria-hidden="true" />;
  return <X className="h-2.5 w-2.5 text-rose-400" aria-hidden="true" />;
}

function entryElapsed(e: AgentDockEntry, now: number): string {
  if (!e.active && e.durationMs != null) return formatDuration(e.durationMs) || "0s";
  return fmtElapsed(now - Date.parse(e.createdAt));
}

/** Live agent dock (TASK-390). Compact by default, with an optional stats
 *  card and a direct link to the full inspector. Shown ONLY while ≥1 agent is
 *  running; the inline AgentReportCard (at the agents' slot in the turn)
 *  carries each finished agent's report. */
export default function FloatingAgentPill({ botId }: { botId: string | null }) {
  const dock = useAgentDock(botId);
  return <AgentDockView dock={dock} scopeKey={botId ?? ""} />;
}

export function AgentDockView({ dock, scopeKey = "" }: { dock: AgentDockState; scopeKey?: string }) {
  // React preserves this component across bot switches and successive turns.
  // Disclosure and inspector state belong to one bot/batch, not that lifetime.
  const first = dock.entries[0];
  const batchKey = JSON.stringify([scopeKey, first?.call.turnId || first?.id]);
  return <AgentDockBatchView key={batchKey} dock={dock} />;
}

function AgentDockBatchView({ dock }: { dock: AgentDockState }) {
  const [modalId, setModalId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const openModal = (id?: string) => {
    setModalId(id ?? dock.entries[0]?.id ?? null);
    setModalOpen(true);
  };

  // Only ever a live overlay: hidden the moment the batch is idle. The modal
  // can outlive that (it was opened mid-run), so keep rendering it if open.
  const show = dock.activeRuns > 0;

  const modal =
    modalOpen && dock.entries.length > 0 ? (
      <SubagentModal
        entries={dock.entries}
        initialId={modalId ?? undefined}
        onClose={() => setModalOpen(false)}
      />
    ) : null;

  return <>
    {show && <LiveAgentDock dock={dock} openModal={openModal} />}
    {modal}
  </>;
}

/** Unmounted on idle so the next run always starts compact, including another
 * agent launched later in the same turn. The inspector may outlive the run. */
function LiveAgentDock({ dock, openModal }: { dock: AgentDockState; openModal: (id?: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [dockExpanded, setDockExpanded] = useState(false);
  const now = useNow(true);

  // The nav is measured at runtime; when the keyboard opens, the chat shell
  // reclaims its space through --app-content-top-inset. Follow that inset rather
  // than leaving the dock at a hard-coded top-16 (or behind a taller nav).
  const top = "calc(var(--app-content-top-inset, var(--app-nav-height, 56px)) + var(--ops-strip-offset, 0px) + var(--event-row-offset, 0px) + 0.5rem)";
  const { latest } = dock;
  const batchStart = Math.min(...dock.entries.map((e) => Date.parse(e.createdAt)));
  const batchElapsed = fmtElapsed(now - batchStart);
  return (
    <>
      {!dockExpanded && (
        <div style={{ top }} className="floating-glass-surface fixed left-2 z-[60] flex max-w-[calc(100vw-1rem)] items-center rounded-full border border-violet-500/25 text-violet-100 sm:left-3">
          <button
            type="button"
            onClick={() => openModal()}
            className="flex min-h-11 min-w-0 items-center gap-2 rounded-l-full pl-3 pr-2 transition-colors hover:bg-white/[0.05] focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-300"
            aria-label="Open agent activity details"
          >
            <Zap className="h-4 w-4 shrink-0 text-violet-300" />
            <span className="truncate text-caption font-semibold tabular-nums">
              {runningLabel(dock)}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setDockExpanded(true)}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-r-full border-l border-white/[0.08] text-white/65 hover:bg-white/[0.05] focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-300"
            aria-label="Show agent stats"
            title="Show agent stats"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      )}
      {dockExpanded && <div
        style={{ top, maxHeight: `calc(100dvh - ${top} - 0.5rem)` }}
        className="floating-glass-surface fixed left-2 z-[60] w-[300px] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-violet-500/25 sm:left-3 sm:max-w-[calc(100vw-1.5rem)]"
        aria-label="Agent stats"
      >
        {/* Header — click to open modal, minimize, chevron to expand rows */}
        <div className="flex items-stretch">
          <button
            type="button"
            onClick={() => openModal()}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-300"
          >
            <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
              <span className="absolute h-4 w-4 animate-ping rounded-full bg-violet-400/25" />
              <Zap className="relative h-3.5 w-3.5 text-violet-300" />
            </span>
            <div className="flex items-center gap-1.5 text-caption font-semibold text-violet-100">
              <span>{runningLabel(dock)}</span>
            </div>
          </button>
          <button
            type="button"
            onClick={() => setDockExpanded(false)}
            className="flex min-h-11 w-11 shrink-0 items-center justify-center border-l border-white/[0.06] text-white/60 transition-colors hover:bg-white/[0.04] hover:text-white/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-300"
            aria-label="Minimize"
          >
            <Minus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex min-h-11 w-11 shrink-0 items-center justify-center border-l border-white/[0.06] text-white/60 transition-colors hover:bg-white/[0.04] hover:text-white/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-300"
            aria-label={expanded ? "Collapse" : "Expand"}
          >
            {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>

        {/* Aggregate metric strip */}
        <div className="flex items-center justify-around border-t border-white/[0.06] px-3 py-2">
          <div title="Provider-reported input, cached input and output, counted once per run. ≥ means some usage is not reported yet, so this is a lower bound; — means none is reported, not zero.">
            <Stat value={tokenText(dock.totalTokens, dock.totalTokensPartial)} label="tokens used" />
          </div>
          <div className="h-6 w-px bg-white/[0.06]" />
          <Stat value={fmtTokens(dock.totalTools)} label="tools" />
          <div className="h-6 w-px bg-white/[0.06]" />
          <Stat value={batchElapsed} label="elapsed" />
        </div>

        {/* Latest activity line */}
        <div className="truncate border-t border-white/[0.06] px-3 py-1.5 text-caption text-white/40">
          {latest ? (
            <>
              <span className="text-white/25">→ </span>
              <span className="text-white/60">{latest.tool}</span>
              <span className="text-white/25"> · {latest.title}</span>
            </>
          ) : (
            "spawning…"
          )}
        </div>

        {/* Expanded per-agent rows */}
        {expanded && (
          <div className="max-h-[50vh] overflow-y-auto border-t border-white/[0.06]">
            {dock.entries.map((e) => (
              <React.Fragment key={e.id}>
              <button
                type="button"
                onClick={() => openModal(e.id)}
                className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-white/[0.04]"
              >
                <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                  {e.queued ? (
                    <Clock className="h-3 w-3 text-white/45" aria-label="Queued behind another resume" />
                  ) : e.active ? (
                    <Loader2 className="h-3 w-3 animate-spin text-cyan-400/70" />
                  ) : e.call.status === "interrupted" ? (
                    <Minus className="h-2.5 w-2.5 text-white/60" aria-label="Interrupted; outcome unknown" />
                  ) : e.failed ? (
                    <X className="h-2.5 w-2.5 text-rose-400" />
                  ) : (
                    <Check className="h-2.5 w-2.5 text-emerald-400" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-caption text-white/70">{e.title}</div>
                  <div className="flex items-center gap-2 text-caption tabular-nums text-white/35">
                    <span>{tokenText(e.tokens, e.tokensPartial)} tok used</span>
                    {e.workers.length > 1 && <span>{e.activeWorkers}/{e.workers.length} running</span>}
                    {e.toolCount > 0 && <span>{e.toolCount}t</span>}
                    <span>{entryElapsed(e, now)}</span>
                    {e.queued ? (
                      <span className="text-white/30">queued</span>
                    ) : e.active && e.lastTool && (
                      <span className="truncate text-white/25">→ {e.lastTool}</span>
                    )}
                  </div>
                  {e.failureReason && (
                    <div className="truncate text-caption text-rose-300/80" title={e.failureReason}>
                      {e.failureReason}
                    </div>
                  )}
                </div>
              </button>
              {e.workers.length > 1 && (
                <ul className="pb-1 pl-8 pr-3" aria-label={`${e.title} workers`}>
                  {e.workers.map((w) => (
                    <li key={w.taskId} className="flex min-w-0 items-center gap-2 py-0.5 text-caption tabular-nums text-white/45">
                      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center"><WorkerIcon status={w.status} /></span>
                      <span className="min-w-0 flex-1 truncate text-white/60" title={w.failureReason ?? w.title}>{w.title}</span>
                      <span className="shrink-0">{WORKER_STATUS[w.status]}</span>
                      {w.tools != null && <span className="shrink-0">{w.tools}t</span>}
                    </li>
                  ))}
                </ul>
              )}
              </React.Fragment>
            ))}
          </div>
        )}
      </div>}
    </>
  );
}
