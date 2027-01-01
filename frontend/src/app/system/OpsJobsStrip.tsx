"use client";

import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, CircleAlert, Clock3, ExternalLink } from "lucide-react";
import Link from "@/lib/AppLink";
import type { SystemFreezeStatus } from "@/lib/systemGate";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { freezeIsLive, freezeLocksMessaging, SystemFreezeRow } from "./SystemFreezeRow";
import { locksMessaging } from "./liveOpsJobs";
import { SystemRestartRows } from "./SystemRestartRow";
import { OPS_STRIP_OFFSET_VAR, opsJobFacts, opsRowElapsed, opsStripCounts, sentence, type OpsStripRow, type OpsStripTone, type RestartBannerRow } from "./opsStrip";
import { keepReadingPosition } from "./keepReadingPosition";
import { OpsJobsOverview } from "./OpsJobsOverview";
import { CallWaitChip, useCallWaitText } from "./CallWaitChip";
import { useOpsRequester } from "./useOpsRequester";
import { TaskLink } from "@/app/tasks/TaskLink";

function ToneMark({ tone, locks = false }: { tone: OpsStripTone; locks?: boolean }) {
  if (tone === "waiting") return <Clock3 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-amber-300" />;
  if (tone === "passed") return <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-300" />;
  if (tone === "failed") return <CircleAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-red-300" />;
  return <span aria-hidden="true" className={`h-[7px] w-[7px] shrink-0 rounded-full ${locks ? "bg-[#ffe066]" : "bg-emerald-300"} motion-safe:animate-status-pulse`} />;
}

const toneText: Record<OpsStripTone, string> = {
  running: "text-[#80e4be]",
  waiting: "text-[#fcd780]",
  passed: "text-emerald-300",
  failed: "text-red-300",
};

/** The folded header is a soft gray row hanging from the menu (TASK-3920): flush
 * and square on top, so no chat text shows between the two, rounded below.
 * It is drawn behind the button, which stays the full row for touch, and blurs
 * what scrolls beneath so the text stays readable. */
const RAISED = "ops-strip-raised relative isolate pl-[calc(18px+var(--strip-bleed-left,0px))] pr-[calc(18px+var(--strip-bleed-right,0px))] before:absolute before:inset-x-2 before:bottom-0.5 before:top-0 before:-z-10 before:rounded-b-[10px] before:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.07)] before:backdrop-blur-[14px] before:transition-colors before:content-[''] motion-reduce:before:transition-none @min-[600px]:pl-[calc(1.5rem+var(--strip-bleed-left,0px))] @min-[600px]:pr-[calc(1.5rem+var(--strip-bleed-right,0px))] focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-sky-400/70";

const raisedTone: Record<OpsStripTone, string> = {
  running: "text-[#f5f9ff] before:bg-[#1d2740]/85 hover:before:bg-[#26324e]/90",
  waiting: "text-[#f5f9ff] before:bg-[#1d2740]/85 hover:before:bg-[#26324e]/90",
  passed: "text-[#9ce7ce] before:bg-[#1d2740]/85 hover:before:bg-[#26324e]/90",
  failed: "text-[#ffbabb] before:bg-[#301b2b]/90 hover:before:bg-[#3b2235]/95",
};

const openTone: Record<OpsStripTone, string> = {
  running: "text-[#f5f9ff] hover:bg-[#182c47]",
  waiting: "text-[#f5f9ff] hover:bg-[#182c47]",
  passed: "text-[#9ce7ce] hover:bg-[#182c47]",
  failed: "bg-[#301b2b] text-[#ffbabb] hover:bg-[#3b2235]",
};

/** A job that stops messages to bots (TASK-4971) is yellow, and so is the
 * header while a job, restart or freeze that does so is open. */
const LOCKS_RAISED = "text-[#fffbeb] before:bg-[#6b5306] hover:before:bg-[#785e0a]";
const LOCKS_OPEN = "bg-[#6b5306] text-[#fffbeb] hover:bg-[#785e0a]";
const LOCKS_ROW = "bg-[#6b5306] focus-within:bg-[#785e0a] hover:bg-[#785e0a]";

/** A turning ring says work is happening; other states keep their own icon. */
function HeaderMark({ tone, locks }: { tone: OpsStripTone; locks: boolean }) {
  if (tone !== "running") return <ToneMark tone={tone} />;
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" strokeWidth="2" className="h-[15px] w-[15px] shrink-0 motion-safe:animate-[spin_1.4s_linear_infinite]">
      <circle cx="8" cy="8" r="6" className={locks ? "stroke-[#ffe066]/25" : "stroke-teal-300/20"} />
      <path d="M8 2a6 6 0 0 1 6 6" strokeLinecap="round" className={locks ? "stroke-[#ffe066]" : "stroke-teal-300"} />
    </svg>
  );
}

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70";

/** One word for the state column; a more exact phase goes in the job's facts. */
function stateWord(row: OpsStripRow): string {
  if (row.tone === "waiting") return "Waiting";
  if (row.tone === "failed") return "Failed";
  if (row.tone === "passed") return "Done";
  return row.phase === "running" ? "Running" : "Active";
}

const PLAIN_PHASES = new Set(["running", "succeeded", "failed"]);

function JobsHeader({ rows, locks, now, expanded, listId, onToggle }: {
  rows: readonly OpsStripRow[];
  locks: boolean;
  now: number;
  expanded: boolean;
  listId: string;
  onToggle: () => void;
}) {
  const counts = opsStripCounts(rows);
  const single = rows.length === 1 ? rows[0] : null;
  const tone: OpsStripTone = single ? single.tone : counts.running ? "running" : counts.waiting ? "waiting" : counts.failed ? "failed" : "passed";
  // A lone job says its exact phase ("building", "waiting for a slot").
  const parts: [OpsStripTone, string][] = single
    ? [[single.tone, single.phase]]
    : ([
        ["running", counts.running, "running"], ["waiting", counts.waiting, "waiting"],
        ["failed", counts.failed, "failed"], ["passed", counts.passed, "done"],
      ] as const).filter(([, count]) => count > 0).map(([part, count, word]) => [part, `${count} ${word}`]);
  const total = `${rows.length} job${single ? "" : "s"}`;
  // TASK-5102: a job held by a live call says so in a chip that never gives way.
  // Open, the job's own row carries it.
  const forCall = !expanded && rows.some((row) => row.waitingFor === "call");
  const callWait = useCallWaitText();
  const summary = [...(single && forCall ? [] : parts.map(([, text]) => text)), ...(forCall ? [callWait] : [])].join(" · ");
  const names = rows.map((row) => row.label).join(", ");
  return (
    <div
      className={`flex shrink-0 ${expanded ? "border-b border-[#304461]" : ""}`}
      style={{ height: "var(--ops-row-height, 36px)" }}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-label={`${expanded ? "Hide" : "Show"} ops jobs: ${single ? `${sentence(single.label)}, ` : `${total}, `}${summary}`}
        title={names}
        className={`flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap text-left text-label font-normal transition-colors @min-[600px]:text-body motion-reduce:transition-none ${expanded ? `pl-[18px] pr-2.5 @min-[600px]:pl-6 @min-[600px]:pr-4 ${FOCUS} ${locks ? LOCKS_OPEN : openTone[tone]}` : `${RAISED} ${locks ? LOCKS_RAISED : raisedTone[tone]}`}`}
      >
        <HeaderMark tone={tone} locks={locks} />
        {single?.phase === "running" ? (
          <span className={`shrink-0 ${locks ? "text-[#ffe066]" : "text-[#9de7d2]"}`}>1 job<span className="hidden @min-[336px]:inline"> running</span></span>
        ) : (
          <>
            <strong className={`shrink-0 font-medium @min-[600px]:inline hidden ${forCall && !single ? "@min-[336px]:inline" : ""}`}>{total}</strong>
            {/* On a phone the chip takes the counts' place; the total stays. */}
            {!(single && forCall) && <span className={`shrink-0 ${forCall ? "hidden @min-[600px]:inline" : ""}`}>
              {parts.map(([part, text], index) => (
                <Fragment key={part}>{index > 0 && " · "}<span className={part !== "running" ? toneText[part] : locks ? "text-[#ffe066]" : "text-[#b8dacf]"}>{text}</span></Fragment>
              ))}
            </span>}
            {forCall && <CallWaitChip />}
          </>
        )}
        {!expanded && <OpsJobsOverview rows={rows} now={now} />}
        <ChevronDown aria-hidden="true" className={`ml-auto h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`} />
      </button>
      {expanded && (
        <Link href="/ops/approvals?tab=operations" className={`flex shrink-0 items-center gap-1.5 border-l border-[#304461] px-2.5 text-label font-medium text-[#8ddaff] hover:bg-white/5 @min-[600px]:px-3.5 @min-[600px]:text-body ${FOCUS}`}>
          Open Ops <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  );
}

/** Each row lays itself out by its own width, so one job per line and two per
 * line use the same markup. */
function JobsList({ id, rows, now }: { id: string; rows: readonly OpsStripRow[]; now: number }) {
  const requester = useOpsRequester();
  const columns = rows.length > 1 ? "@min-[1200px]:grid-cols-2 @min-[2400px]:grid-cols-4" : "";
  return (
    <ul
      id={id}
      aria-label="Running ops jobs"
      className={`grid max-h-[min(52dvh,310px)] grid-cols-1 overflow-y-auto overscroll-contain bg-[#0c192e] tabular-nums scrollbar-thin @min-[600px]:max-h-[min(52dvh,260px)] ${columns}`}
    >
      {rows.map((row) => {
        const { repo, what, suite, meta } = opsJobFacts(row);
        const phase = PLAIN_PHASES.has(row.phase) ? null : sentence(row.phase);
        const started = row.job.submitted_at && `${row.waitingFor ? "Queued" : "Started"} ${new Date(row.job.submitted_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
        const facts = [row.waitingFor === "call" ? <CallWaitChip /> : phase ?? suite, ...meta, started].filter(Boolean);
        return (
          <li
            key={row.job.id}
            data-ops-job={row.job.id}
            data-locks-messaging={row.locks ? "" : undefined}
            className={`@container min-w-0 border-b border-[#23324a] shadow-[inset_-1px_0_#32435d] ${row.locks ? LOCKS_ROW : `focus-within:bg-[#13243c] hover:bg-[#13243c] ${row.tone === "waiting" ? "bg-amber-500/[0.03]" : ""}`}`}
          >
            <div className="grid h-full grid-cols-[minmax(0,1fr)_82px_64px] items-center gap-x-1.5 px-3 pb-0.5 pt-1.5 [grid-template-areas:'info_timing_action'_'who_task_action'] @min-[600px]:min-h-[54px] @min-[600px]:grid-cols-[minmax(0,1fr)_96px_90px_62px_70px] @min-[600px]:gap-x-2 @min-[600px]:py-1 @min-[600px]:pl-4 @min-[600px]:pr-2.5 @min-[600px]:[grid-template-areas:'info_who_task_timing_action'] @min-[790px]:grid-cols-[minmax(0,1fr)_118px_98px_100px_74px] @min-[790px]:gap-x-3.5 @min-[790px]:px-4 @min-[960px]:min-h-12 @min-[960px]:py-0.5">
              <div className="min-w-0 [grid-area:info] [overflow-wrap:anywhere] @min-[960px]:flex @min-[960px]:flex-wrap @min-[960px]:items-center @min-[960px]:gap-x-4">
                <div className="text-body font-medium text-[#eaf1fc]">
                  {repo}<span className={`font-normal ${row.locks || row.tone === "waiting" ? "text-[#fde3a8]" : "text-[#cfdbef]"}`}>{repo && " · "}{what}</span>
                </div>
                <div className={`text-caption ${row.locks ? "text-[#ffefb8]" : "text-[#aebfd7]"}`}>
                  {facts.map((fact, index) => <Fragment key={index}><span className="inline-block max-w-full">{fact}{index < facts.length - 1 && " ·"}</span>{" "}</Fragment>)}
                  {row.error && <span className="text-red-300">{row.error}</span>}
                </div>
              </div>
              <span className="flex min-w-0 text-label text-[#eaf1fc] [grid-area:who]">{requester(row.requester)}</span>
              {row.card && <TaskLink taskRef={row.card} className={`inline-flex min-h-11 items-center justify-center rounded-md [grid-area:task] hover:bg-white/5 ${FOCUS}`} />}
              <div className="text-right [grid-area:timing]">
                <div className={`flex items-center justify-end gap-1.5 text-caption ${row.locks ? "text-[#ffe066]" : toneText[row.tone]}`}><ToneMark tone={row.tone} locks={row.locks} />{stateWord(row)}</div>
                <div className="text-body font-medium text-[#f1f5f9]">{opsRowElapsed(row, now)}</div>
              </div>
              <Link
                href={row.href}
                aria-label={`Details for ${[repo, what, row.card].filter(Boolean).join(", ")}`}
                className={`inline-flex min-h-11 items-center justify-center rounded-md text-body font-medium text-[#8ddaff] [grid-area:action] hover:bg-white/5 ${FOCUS}`}
              >
                Details
              </Link>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Running ops jobs in one row under the menus (TASK-3752). The row sums the
 * jobs up as fully as its width allows and expands into a list of every job, over the
 * page. A live freeze or restart is a persistent row at the bottom, shown
 * collapsed or open, with or without jobs (TASK-2854); while one shows, the
 * strip publishes its full collapsed height so pages and floating overlays
 * (event row, reasoning drawer, timeline) start below it. Jobs alone fit the
 * row and publish nothing.
 */
export default function OpsJobsStrip({ rows, now, freeze, restarts = [] }: {
  rows: readonly OpsStripRow[];
  now: number;
  freeze?: SystemFreezeStatus;
  restarts?: readonly RestartBannerRow[];
}) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const dockRef = useRef<HTMLDivElement | null>(null);
  const freezeRef = useRef<HTMLDivElement | null>(null);
  const restartRef = useRef<HTMLDivElement | null>(null);
  const hasJobs = rows.length > 0;
  const frozen = freezeIsLive(freeze);
  const restarting = restarts.length > 0;
  const shown = hasJobs || frozen || restarting;
  const open = expanded && hasJobs;
  const locks = rows.some((row) => row.locks) || restarts.some((row) => locksMessaging(row.job)) || freezeLocksMessaging(freeze);

  // Before paint: the page makes room for the folded strip in the frame it
  // appears, grows or goes (globals.css). Freeze and restart rows have no fixed
  // height, so they are measured; the jobs row alone needs no measuring.
  useLayoutEffect(() => {
    const parts = [restartRef.current, freezeRef.current].filter((el): el is HTMLDivElement => !!el);
    const update = () => keepReadingPosition(() => {
      const root = document.documentElement;
      root.toggleAttribute("data-ops-row-shown", shown);
      if (!parts.length) { root.style.removeProperty(OPS_STRIP_OFFSET_VAR); return; }
      const row = Number.parseFloat(getComputedStyle(root).getPropertyValue("--ops-row-height")) || 0;
      const extra = parts.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0);
      root.style.setProperty(OPS_STRIP_OFFSET_VAR, `${Math.ceil(hasJobs ? row + extra : Math.max(row, extra))}px`);
    });
    update();
    if (!parts.length) return;
    const observer = new ResizeObserver(update);
    for (const el of parts) observer.observe(el);
    return () => observer.disconnect();
  }, [shown, hasJobs, frozen, restarting]);
  useLayoutEffect(() => () => {
    document.documentElement.removeAttribute("data-ops-row-shown");
    document.documentElement.style.removeProperty(OPS_STRIP_OFFSET_VAR);
  }, []);

  // The strip stays mounted while idle, so the next job must not inherit an open list.
  if (expanded && !hasJobs) setExpanded(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || dockRef.current?.contains(target)) return;
      setExpanded(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);
  useOverlayEscape(open, () => setExpanded(false));

  if (!shown) return null;

  return (
    <div
      ref={dockRef}
      data-ops-jobs-strip
      data-expanded={open ? "" : undefined}
      data-frozen={frozen ? "" : undefined}
      role="status"
      aria-live="polite"
      // Folded jobs sit on the page itself; the open list and a freeze need a solid ground.
      className={`@container pointer-events-auto flex min-w-0 flex-col overflow-hidden ${hasJobs && !open && !frozen ? "" : "bg-[#101e34]"}`}
      // A lone freeze or restart row fills the row.
      style={{ minHeight: "var(--ops-row-height, 0px)" }}
    >
      {hasJobs && <JobsHeader rows={rows} locks={locks} now={now} expanded={open} listId={listId} onToggle={() => setExpanded(!expanded)} />}
      {open && <JobsList id={listId} rows={rows} now={now} />}
      {restarting && <SystemRestartRows ref={restartRef} rows={restarts} now={now} />}
      {frozen && <SystemFreezeRow ref={freezeRef} status={freeze} />}
    </div>
  );
}
