"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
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

const headerTone: Record<OpsStripTone, string> = {
  running: "text-[#ebf2ff] hover:bg-[#172b46]",
  waiting: "text-[#ebf2ff] hover:bg-[#172b46]",
  passed: "text-[#9ce7ce] hover:bg-[#172b46]",
  failed: "bg-[#301b2b] text-[#ffbabb] hover:bg-[#3b2235]",
};

/** One fact in a job row: moves to the next line whole, and only breaks inside when wider than the row. */
const FACT = "inline-block max-w-full";

const sentence =(text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function JobsHeader({ rows, now, expanded, onToggle }: {
  rows: readonly OpsStripRow[];
  now: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { count, running, waiting } = opsStripHeadline(rows);
  const single = rows.length === 1 ? rows[0] : null;
  const tone: OpsStripTone = single ? single.tone : running ? "running" : waiting ? "waiting" : rows[0].tone;
  const title = single ? sentence(single.label) : `${rows.length} jobs`;
  const subline = single ? [single.phase, ...single.detail, single.card, single.requester].filter(Boolean).join(" · ") : count;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-label={`${expanded ? "Hide" : "Show"} ops jobs: ${title}, ${subline}`}
      title={single ? `${title} · ${subline}` : rows.map((row) => row.label).join(", ")}
      className={`flex w-full min-w-0 shrink-0 items-center gap-2 border-b border-[#304461] px-4 text-left text-body font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 motion-reduce:transition-none ${headerTone[tone]}`}
      style={{ height: "var(--ops-row-height, 36px)" }}
    >
      <ToneMark tone={tone} />
      <span className="max-w-[60%] shrink-0 truncate">{title}</span>
      <span className={`min-w-0 truncate font-normal ${tone === "failed" ? "" : "text-[#bbcade]"}`}>{subline}</span>
      {/* Several jobs have no one clock; each row in the list carries its own. */}
      {single && <span className="ml-auto shrink-0 pl-2 tabular-nums">{opsRowElapsed(single, now)}</span>}
      <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${single ? "" : "ml-auto"} ${expanded ? "rotate-180" : ""}`} />
    </button>
  );
}

/**
 * Running ops jobs in one row under the menus (TASK-3752). The row
 * expands into a list of every job, over the page. A live freeze or restart is
 * a persistent row at the bottom, shown collapsed or open, with or without
 * jobs (TASK-2854); while one shows, the strip publishes its full collapsed
 * height so floating overlays (event row, reasoning drawer, timeline) stack
 * below it. Jobs alone fit the row and publish nothing.
 */
export default function OpsJobsStrip({ rows, now, freeze, restarts = [] }: {
  rows: readonly OpsStripRow[];
  now: number;
  freeze?: SystemFreezeStatus;
  restarts?: readonly RestartBannerRow[];
}) {
  const [expanded, setExpanded] = useState(false);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const freezeRef = useRef<HTMLDivElement | null>(null);
  const restartRef = useRef<HTMLDivElement | null>(null);
  const hasJobs = rows.length > 0;
  const frozen = freezeIsLive(freeze);
  const restarting = restarts.length > 0;
  const shown = hasJobs || frozen || restarting;
  const open = expanded && hasJobs;

  // Before paint, and before the offset below reads the row: the page makes room
  // for the strip in the frame it appears (--ops-row-height in globals.css).
  useLayoutEffect(() => {
    if (!shown) return;
    const root = document.documentElement;
    root.setAttribute("data-ops-row-shown", "");
    return () => root.removeAttribute("data-ops-row-shown");
  }, [shown]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const parts = [restartRef.current, freezeRef.current].filter((el): el is HTMLDivElement => !!el);
    if (parts.length === 0) return;
    const update = () => {
      const row = Number.parseFloat(getComputedStyle(root).getPropertyValue("--ops-row-height")) || 0;
      const extra = parts.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0);
      root.style.setProperty(OPS_STRIP_OFFSET_VAR, `${Math.ceil(hasJobs ? row + extra : Math.max(row, extra))}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    for (const el of parts) observer.observe(el);
    return () => { observer.disconnect(); root.style.removeProperty(OPS_STRIP_OFFSET_VAR); };
  }, [hasJobs, frozen, restarting]);

  // The strip stays mounted while idle, so the next job must not inherit an open list.
  if (expanded && !hasJobs) setExpanded(false);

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
      className="pointer-events-auto flex min-w-0 flex-col overflow-hidden bg-[#101e34]"
      // A lone freeze or restart row fills the row.
      style={{ minHeight: "var(--ops-row-height, 0px)" }}
    >
      {hasJobs && <JobsHeader rows={rows} now={now} expanded={open} onToggle={() => setExpanded(!expanded)} />}
      {open && (
        <ul aria-label="Running ops jobs" className="max-h-[min(52dvh,260px)] overflow-y-auto border-b border-[#304461] bg-[#0c192e] text-body shadow-[0_16px_32px_rgba(0,0,0,0.45)] scrollbar-thin">
          {rows.map((row) => (
            <li key={row.job.id} data-ops-job={row.job.id} className="flex min-w-0 gap-2 border-b border-white/5 px-4 py-2 last:border-b-0">
              <span className="flex h-5 shrink-0 items-center"><ToneMark tone={row.tone} /></span>
              {/* The clock ends the first line and the action the last, so neither
                  takes a column from the text. Lines break between facts. */}
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <div className="flex min-w-0 gap-3">
                  <span className="min-w-0 flex-1">
                    <strong className={FACT + " font-medium text-white/85"}>{sentence(row.label)} ·</strong>{" "}
                    {row.detail.map((fact, index) => <Fragment key={index}><span className={FACT + " text-white/70"}>{fact} ·</span>{" "}</Fragment>)}
                    <span className={`${FACT} ${phaseTone[row.tone]}`}>{row.phase}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-white/60">{opsRowElapsed(row, now)}</span>
                </div>
                <div className="flex min-w-0 items-end gap-3 text-caption text-white/60">
                  <span className="min-w-0 flex-1">
                    <span className={FACT}>by {row.requester}{(row.card || row.job.submitted_at) && " ·"}</span>{" "}
                    {row.card && <><span className={FACT}><TaskLink taskRef={row.card} className="text-white/75 hover:text-white hover:underline">{row.card}</TaskLink>{row.job.submitted_at && " ·"}</span>{" "}</>}
                    {row.job.submitted_at && <span className={FACT}>{row.waitingFor === "slot" ? "queued" : "started"} {new Date(row.job.submitted_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>}
                  </span>
                  {/* 44px target; the negative margin keeps it from growing the line. */}
                  <Link
                    href={row.href}
                    className="-my-3 -mr-2 inline-flex min-h-11 shrink-0 items-center rounded-md px-2 text-body font-medium text-sky-300 underline-offset-2 hover:text-sky-200 hover:underline focus-visible:outline-2 focus-visible:outline-sky-300"
                  >
                    {row.action}
                  </Link>
                </div>
              </div>
            </li>
          ))}
          <li>
            <Link href="/ops/approvals?tab=operations" className="flex min-h-11 items-center gap-1.5 px-4 font-medium text-sky-300 hover:bg-white/[0.04] hover:text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70">
              Open Ops <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          </li>
        </ul>
      )}
      {restarting && <SystemRestartRows ref={restartRef} rows={restarts} now={now} />}
      {frozen && <SystemFreezeRow ref={freezeRef} status={freeze} />}
    </div>
  );
}
