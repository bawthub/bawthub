"use client";

import React, { useEffect, useRef, useState } from "react";
import { Zap, Loader2, Check, X, Minus, Clock } from "lucide-react";
import type { AgentDockEntry, AgentDockState, AgentWorker } from "./useAgentDock";
import SubagentModal from "./SubagentModal";
import { fmtElapsed, tokenText, useNow } from "./FloatingAgentPill";
import { formatDuration } from "../chatTimestamps";
import { useFoldPanel } from "../useFoldPanel";

/** TASK-3085: the dock line shows agents while any is queued or running,
 *  including background agents after the reply has finished. No linger. */
export function agentSegmentVisible(dock: AgentDockState): boolean {
  return dock.activeRuns > 0 || dock.queuedCount > 0;
}

/** "2 agents · 1 queued · 1 done": the count part, which never truncates. */
export function agentCountLabel(dock: AgentDockState): string {
  const live = dock.activeCount;
  const parts: string[] = [];
  if (live > 0 || dock.queuedCount === 0) parts.push(`${live} ${live === 1 ? "agent" : "agents"}`);
  if (dock.queuedCount > 0) parts.push(`${dock.queuedCount} queued`);
  const done = dock.entries.filter((e) => !e.active && !e.queued).length;
  if (done > 0) parts.push(`${done} done`);
  return parts.join(" · ");
}

/** What is running: one agent's title and last tool, else the newest activity. */
export function agentActivityLabel(dock: AgentDockState): { title: string; tool: string | null } | null {
  const running = dock.entries.filter((e) => e.active && !e.queued);
  if (running.length === 1) return { title: running[0].title, tool: running[0].lastTool };
  if (dock.latest) return { title: dock.latest.title, tool: dock.latest.tool };
  return running[0] ? { title: running[0].title, tool: null } : null;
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

function EntryIcon({ e }: { e: AgentDockEntry }) {
  if (e.queued) return <Clock className="h-3 w-3 text-white/45" aria-label="Queued behind another resume" />;
  if (e.active) return <Loader2 className="h-3 w-3 animate-spin text-cyan-400/70" aria-label="Running" />;
  if (e.call.status === "interrupted") return <Minus className="h-2.5 w-2.5 text-white/60" aria-label="Interrupted; outcome unknown" />;
  if (e.failed) return <X className="h-2.5 w-2.5 text-rose-400" aria-label="Failed" />;
  return <Check className="h-2.5 w-2.5 text-emerald-400" aria-label="Done" />;
}

function entryElapsed(e: AgentDockEntry, now: number): string {
  if (!e.active && e.durationMs != null) return formatDuration(e.durationMs) || "0s";
  return fmtElapsed(now - Date.parse(e.createdAt));
}

/** The expanded list: one row per run, workflow workers nested. */
export function AgentDockList({ dock, now, onOpen }: { dock: AgentDockState; now: number; onOpen: (id: string) => void }) {
  return (
    <div role="list" aria-label="Agents">
      {dock.entries.map((e) => (
        <div role="listitem" key={e.id} className="border-b border-white/5 last:border-b-0">
          <button
            type="button"
            onClick={() => onOpen(e.id)}
            className="flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-violet-300/70"
          >
            <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center"><EntryIcon e={e} /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-caption text-white/80">{e.title}</span>
              <span className="flex min-w-0 items-center gap-2 text-caption tabular-nums text-white/45">
                {e.queued ? <span>queued</span> : e.active && e.lastTool && <span className="min-w-0 truncate">→ {e.lastTool}</span>}
                {e.workers.length > 1 && <span className="shrink-0">{e.activeWorkers}/{e.workers.length} running</span>}
                {e.toolCount > 0 && <span className="shrink-0">{e.toolCount} tools</span>}
                <span className="shrink-0">{entryElapsed(e, now)}</span>
                <span className="shrink-0" title="Provider-reported tokens; ≥ is a lower bound, — is not reported">{tokenText(e.tokens, e.tokensPartial)} tok</span>
              </span>
              {e.failureReason && (
                <span className="block truncate text-caption text-rose-300/85" title={e.failureReason}>{e.failureReason}</span>
              )}
            </span>
          </button>
          {e.workers.length > 1 && (
            <ul className="pb-1.5 pl-8 pr-3" aria-label={`${e.title} workers`}>
              {e.workers.map((w) => (
                <li key={w.taskId} className="flex min-w-0 items-center gap-2 py-0.5 text-caption tabular-nums text-white/50">
                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center"><WorkerIcon status={w.status} /></span>
                  <span className="min-w-0 flex-1 truncate text-white/65" title={w.failureReason ?? w.title}>{w.title}</span>
                  <span className="shrink-0">{WORKER_STATUS[w.status]}</span>
                  {w.tools != null && <span className="shrink-0">{w.tools} tools</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * TASK-3085: the agents half of the composer dock line. Closed, it says what is
 * running; open, the list overlays the chat above the line (no layout
 * movement). Escape or an outside tap closes it and returns focus here.
 */
export default function AgentDockSegment({
  dock,
  expanded,
  onExpandedChange,
  panelHost,
  compact = false,
}: {
  dock: AgentDockState;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  /** Element the open list is positioned against (the whole dock line). */
  panelHost: React.RefObject<HTMLElement | null>;
  /** Sharing the bar with changed files: only the running count, sized to it. */
  compact?: boolean;
}) {
  const now = useNow(true);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const [modalId, setModalId] = useState<string | null>(null);
  const fold = useFoldPanel(expanded);

  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || panelHost.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[aria-modal="true"]')) return;
      onExpandedChange(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('[aria-modal="true"]')) return;
      onExpandedChange(false);
      toggleRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [expanded, onExpandedChange, panelHost]);

  const activity = agentActivityLabel(dock);
  const starts = dock.entries.map((e) => Date.parse(e.createdAt)).filter(Number.isFinite);
  const elapsed = starts.length ? fmtElapsed(now - Math.min(...starts)) : "";

  return (
    <>
      <button
        ref={toggleRef}
        type="button"
        data-agent-dock-toggle
        aria-expanded={expanded}
        aria-label={`${agentCountLabel(dock)}${activity ? `: ${activity.title}` : ""}. Show agents`}
        onClick={() => onExpandedChange(!expanded)}
        className={`${compact ? "min-w-11 shrink-0 justify-center border-r border-white/10" : "@container/agents min-w-0 flex-1"} flex h-full items-center gap-1.5 px-2 text-left text-caption text-violet-100 transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-violet-300/70 motion-reduce:transition-none`}
      >
        <Zap aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-violet-300" />
        <span className="shrink-0 font-semibold tabular-nums">{compact
          // On a phone the icon and number leave a filename in reach; the button's label says the rest.
          ? <>{dock.activeCount || dock.queuedCount}<span className="hidden @min-[33rem]/dock:inline"> {dock.activeCount ? (dock.activeCount === 1 ? "agent" : "agents") : "queued"}</span></>
          : agentCountLabel(dock)}</span>
        {!compact && activity && (
          <span className="min-w-0 truncate text-white/70">
            <span className="text-white/35"> · </span>{activity.title}
            {activity.tool && <span className="hidden text-white/50 @min-[22rem]/agents:inline"> → {activity.tool}</span>}
          </span>
        )}
        {!compact && elapsed && <span className="ml-auto shrink-0 pl-1 tabular-nums text-white/55">{elapsed}</span>}
      </button>
      {fold.mounted && (
        <div
          {...fold.panelProps}
          role="region"
          aria-label="Running agents"
          className="floating-glass-surface dock-panel-in absolute inset-x-0 bottom-full overflow-y-auto rounded-t-lg border-b border-white/5 scrollbar-thin"
        >
          <AgentDockList dock={dock} now={now} onOpen={setModalId} />
        </div>
      )}
      {modalId && dock.entries.length > 0 && (
        <SubagentModal entries={dock.entries} initialId={modalId} onClose={() => setModalId(null)} />
      )}
    </>
  );
}
