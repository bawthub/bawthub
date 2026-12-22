"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { CheckCircle2, ChevronDown, CircleAlert, Clock3, ExternalLink } from "lucide-react";
import Link from "@/lib/AppLink";
import type { SystemFreezeStatus } from "@/lib/systemGate";
import { freezeIsLive, SystemFreezeRow } from "./SystemFreezeRow";
import { SystemRestartRows } from "./SystemRestartRow";
import { OPS_STRIP_OFFSET_VAR, opsRowElapsed, opsStripHeadline, type OpsStripRow, type OpsStripTone, type RestartBannerRow } from "./opsStrip";
import { TaskLink } from "@/app/tasks/TaskLink";

function ToneMark({ tone }: { tone: OpsStripTone }) {
  if (tone === "waiting") return <Clock3 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-amber-300" />;
  if (tone === "passed") return <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-300" />;
  if (tone === "failed") return <CircleAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-red-300" />;
  return (
    <span aria-hidden="true" className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
      <span className="h-[7px] w-[7px] rounded-full bg-amber-300 shadow-[0_0_6px_rgba(252,211,77,0.8)] motion-safe:animate-status-pulse" />
    </span>
  );
}

const phaseTone: Record<OpsStripTone, string> = {
  running: "text-white/60",
  waiting: "text-amber-300",
  passed: "text-emerald-300",
  failed: "text-red-300",
};

function JobsHeader({ rows, now, expanded, onToggle, headerRef }: {
  rows: readonly OpsStripRow[];
  now: number;
  expanded: boolean;
  onToggle: () => void;
  headerRef: RefObject<HTMLDivElement | null>;
}) {
  const { count, running, waiting } = opsStripHeadline(rows);
  const single = rows.length === 1 ? rows[0] : null;
  const leadTone: OpsStripTone = running ? "running" : waiting ? "waiting" : rows[0].tone;
  const summary = single
    ? [single.label, ...single.detail, single.phase, single.card, single.requester].filter(Boolean).join(" · ")
    : `${count}: ${rows.map((row) => row.label).join(", ")}`;
  return (
    <div
      ref={headerRef}
      className={`flex min-h-8 min-w-0 items-center text-caption bg-white/[0.055] text-white/75 sm:min-h-7 ${expanded ? "border-b border-white/10" : ""}`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-label={`${expanded ? "Collapse" : "Expand"} running ops jobs: ${summary}`}
        title={summary}
        className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 px-2 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 motion-reduce:transition-none sm:min-h-7"
      >
        <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "" : "-rotate-90"}`} />
        <ToneMark tone={single ? single.tone : leadTone} />
        {single ? (
          <>
            <span className="min-w-0 truncate">
              <strong className="font-medium text-white/85">{single.label}</strong>
              {single.detail.length > 0 && <span className="text-white/70"> · {single.detail.join(" · ")}</span>}
              <span className={phaseTone[single.tone]}> · {single.phase}</span>
              <span className="text-white/45">{single.card ? ` · ${single.card}` : ""} · {single.requester}</span>
            </span>
            <span className="shrink-0 pl-2 tabular-nums text-white/60">{opsRowElapsed(single, now)}</span>
          </>
        ) : (
          <>
            <strong className="shrink-0 font-medium text-white/85">{count}</strong>
            <span className="min-w-0 truncate text-white/60">
              {rows.map((row) => (
                <span key={row.job.id}>
                  {" · "}
                  <span className={row.tone === "running" ? undefined : phaseTone[row.tone]}>{row.detail[0] ? `${row.detail[0]} ` : ""}{row.label}</span>
                  {row.tone === "waiting"
                    ? (row.waitingFor === "approval" ? " waiting approval" : " waiting")
                    : <span className="tabular-nums"> {opsRowElapsed(row, now)}</span>}
                </span>
              ))}
            </span>
          </>
        )}
      </button>
      <Link
        href={single ? single.href : "/ops/approvals?tab=operations"}
        aria-label={single ? `Open ${single.label} in Ops` : "Open Ops"}
        title={single ? `Open ${single.label} in Ops` : "Open Ops"}
        className="flex h-8 aspect-square shrink-0 items-center justify-center border-l border-white/5 text-white/50 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 motion-reduce:transition-none sm:h-7"
      >
        <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
      </Link>
    </div>
  );
}

/**
 * Running ops jobs, docked to the bottom edge of the top bar (TASK-2702).
 * Built like the changed-files dock: one glass row that expands into a drawer,
 * here growing downward. A live freeze is a persistent row at the bottom of
 * the drawer, shown collapsed or open, with or without jobs (TASK-2854).
 * While shown it publishes its collapsed height (jobs header plus freeze
 * row) so floating overlays (event row, reasoning drawer, timeline) stack
 * below it. Page content never reserves space for it: the strip floats over
 * pages (TASK-3145).
 */
export default function OpsJobsStrip({ rows, now, freeze, restarts = [] }: {
  rows: readonly OpsStripRow[];
  now: number;
  freeze?: SystemFreezeStatus;
  restarts?: readonly RestartBannerRow[];
}) {
  const [expanded, setExpanded] = useState(false);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const freezeRef = useRef<HTMLDivElement | null>(null);
  const restartRef = useRef<HTMLDivElement | null>(null);
  const hasJobs = rows.length > 0;
  const frozen = freezeIsLive(freeze);
  const restarting = restarts.length > 0;
  const shown = hasJobs || frozen || restarting;
  const open = expanded && hasJobs;

  useLayoutEffect(() => {
    const root = document.documentElement;
    const parts = [headerRef.current, restartRef.current, freezeRef.current].filter((el): el is HTMLDivElement => !!el);
    if (!shown || parts.length === 0) { root.style.removeProperty(OPS_STRIP_OFFSET_VAR); return; }
    const update = () => root.style.setProperty(OPS_STRIP_OFFSET_VAR,
      `${Math.ceil(parts.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0))}px`);
    update();
    const observer = new ResizeObserver(update);
    for (const el of parts) observer.observe(el);
    return () => { observer.disconnect(); root.style.removeProperty(OPS_STRIP_OFFSET_VAR); };
  }, [shown, hasJobs, frozen, restarting]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || dockRef.current?.contains(target)) return;
      setExpanded(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!shown) return null;

  return (
    <div
      ref={dockRef}
      data-ops-jobs-strip
      data-expanded={open ? "" : undefined}
      data-frozen={frozen ? "" : undefined}
      role="status"
      aria-live="polite"
      className={`floating-glass-surface floating-changed-files-dock pointer-events-auto relative mx-auto min-w-0 overflow-hidden rounded-b-lg border border-t-0 ${frozen ? "border-sky-300/50" : restarting ? "border-amber-300/50" : ""}`}
      // TASK-2776: a centered pill as wide as its text, growing up to the column.
      style={{ width: "fit-content", minWidth: open || frozen || restarting ? "min(100%, 24rem)" : undefined, maxWidth: "100%" }}
    >
      {hasJobs && <JobsHeader rows={rows} now={now} expanded={open} onToggle={() => setExpanded(!expanded)} headerRef={headerRef} />}
      {open && (
        <ul aria-label="Running ops jobs" className="max-h-[min(52dvh,28rem)] overflow-y-auto text-caption scrollbar-thin">
          {rows.map((row) => (
            <li key={row.job.id} data-ops-job={row.job.id} className={`flex min-w-0 items-center gap-2 border-b border-white/5 px-2 py-1.5 last:border-b-0 ${row.tone === "passed" || row.tone === "failed" ? "opacity-80" : ""}`}>
              <ToneMark tone={row.tone} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  <strong className="font-medium text-white/85">{row.label}</strong>
                  {row.detail.length > 0 && <span className="text-white/70"> · {row.detail.join(" · ")}</span>}
                  <span className={phaseTone[row.tone]}> · {row.phase}</span>
                </span>
                <span className="block truncate text-white/45">
                  by {row.requester}
                  {row.card && <> · <TaskLink taskRef={row.card} className="text-white/60 hover:text-white hover:underline">{row.card}</TaskLink></>}
                  {row.job.submitted_at && <> · {row.waitingFor === "slot" ? "queued" : "started"} {new Date(row.job.submitted_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</>}
                </span>
              </span>
              <span className="shrink-0 tabular-nums text-white/60">{opsRowElapsed(row, now)}</span>
              <Link
                href={row.href}
                className="-my-1 inline-flex min-h-8 shrink-0 items-center rounded-md px-1.5 font-medium text-sky-300 underline-offset-2 hover:text-sky-200 hover:underline focus-visible:outline-2 focus-visible:outline-sky-300"
              >
                {row.action}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {restarting && <SystemRestartRows ref={restartRef} rows={restarts} now={now} />}
      {frozen && <SystemFreezeRow ref={freezeRef} status={freeze} />}
    </div>
  );
}
