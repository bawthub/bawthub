"use client";

import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Clock3 } from "lucide-react";
import { groupByRepo, isTestRun, opsJobFacts, opsRowElapsed, type OpsStripRow } from "./opsStrip";
import { useOpsRequester } from "./useOpsRequester";

const startedAt = (row: OpsStripRow) => row.job.submitted_at
  ? new Date(row.job.submitted_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  : null;

const taskNumber = (card: string) => card.replace(/^TASK-/, "#");

/** The value every row shares, or null when they differ. */
function shared<T>(values: readonly T[]): T | null {
  return values.length > 0 && values.every((value) => value === values[0]) ? values[0] : null;
}

function Section({ children, waiting = false, shrink = false }: { children: ReactNode; waiting?: boolean; shrink?: boolean }) {
  return (
    <span
      data-waiting={waiting ? "" : undefined}
      className={`flex items-center gap-2 border-l border-[#3a4d66] pl-2 @min-[520px]:pl-3.5 @min-[1800px]:gap-3 @min-[1800px]:pl-4 ${waiting ? "text-[#ffda83]" : ""} ${shrink ? "min-w-0 flex-1" : "shrink-0"}`}
    >
      {children}
    </span>
  );
}

const Strong = ({ children }: { children: ReactNode }) => <b className="font-medium text-[#f0f6ff]">{children}</b>;
const Ref = ({ children }: { children: ReactNode }) => <span className="font-mono text-caption text-[#a7dafa]">{children}</span>;

/**
 * The folded strip's summary, richest first. The caller shows the first one
 * that fits, so a wide strip names every job and a phone keeps the longest
 * run and what is waiting.
 */
function summaries(rows: readonly OpsStripRow[], now: number, requester: (id: string) => ReactNode): ReactNode[] {
  const clock = (row: OpsStripRow) => <span className="min-w-[4.3ch] text-right font-medium tabular-nums text-[#f2f7ff]">{opsRowElapsed(row, now)}</span>;
  const name = (row: OpsStripRow) => {
    const { repo, what } = opsJobFacts(row);
    return <span>{repo && <><Strong>{repo}</Strong> · </>}{what}</span>;
  };
  const by = shared(rows.map((row) => row.requester));
  const suite = shared(rows.map((row) => opsJobFacts(row).suite));
  const who = by && <Section><span className="flex items-center gap-1.5">{requester(by)}{suite && <span>· {suite}</span>}</span></Section>;

  if (rows.length === 1) {
    const row = rows[0];
    const { meta } = opsJobFacts(row);
    const started = startedAt(row);
    // Always keeps the clock; the text gives way first.
    const short = (
      <Section shrink>
        <span className="min-w-0 truncate">{name(row)}{row.error && ` · ${row.error}`}</span>
        <span className="ml-auto shrink-0">{clock(row)}</span>
      </Section>
    );
    const full = (
      <>
        {who}
        <Section><span>{name(row)}{meta.map((fact, index) => <Fragment key={index}> · {fact}</Fragment>)}</span></Section>
        {row.error && <Section>{row.error}</Section>}
        <Section>{row.card && <Ref>{row.card}</Ref>}{started && <span>{row.waitingFor === "slot" ? "Queued" : "Started"} {started}</span>}{clock(row)}</Section>
      </>
    );
    return row.error ? [full, short] : [full, <Section key="medium">{name(row)}{row.card && <Ref>{row.card}</Ref>}{clock(row)}</Section>, short];
  }

  const running = rows.filter((row) => row.tone === "running");
  const waiting = rows.filter((row) => row.tone === "waiting");
  const finished = rows.filter((row) => row.tone === "failed" || row.tone === "passed");
  const projects = groupByRepo(running);

  const pairs = (mode: "full" | "medium" | "short") => projects.map((group) => (
    <Section key={group.repo ?? ""}>
      <Strong>{group.repo ?? "Other"}</Strong>
      {group.rows.map((row) => {
        const { what } = opsJobFacts(row);
        return (
          <span key={row.job.id} className="inline-flex items-center gap-1.5">
            {row.card && <Ref>{mode === "short" ? taskNumber(row.card) : row.card}</Ref>}
            {(mode === "full" || !row.card || !isTestRun(row)) && <span>{row.card && "· "}{what}</span>}
            {clock(row)}
          </span>
        );
      })}
    </Section>
  ));
  const counts = projects.map((group) => {
    const noun = group.rows.every(isTestRun) ? "test run" : "job";
    return <Section key={group.repo ?? ""}><Strong>{group.repo ?? "Other"}</Strong>{group.rows.length} {noun}{group.rows.length === 1 ? "" : "s"}</Section>;
  });
  // Rows arrive oldest first. An approval needs a person, so it leads the queue.
  const oldest = running[0];
  const longest = (mode: "full" | "medium" | "short") => oldest && (
    <Section>Longest{mode === "full" && <> running {name(oldest)}</>}{mode !== "short" && oldest.card && <Ref>{oldest.card}</Ref>}{clock(oldest)}</Section>
  );
  const next = waiting.find((row) => row.waitingFor === "approval") ?? waiting[0];
  const queued = (mode: "full" | "medium" | "short") => {
    if (!next) return null;
    const approval = next.waitingFor === "approval";
    const reason = approval
      ? mode === "short" ? "Approval" : "Waiting for approval"
      : mode === "short" ? "In queue" : waiting.length > 1 ? "First in queue" : "Waiting for a slot";
    return (
      <Section waiting>
        <Clock3 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        {mode === "full" && name(next)}
        {mode !== "short" && next.card && <Ref>{next.card}</Ref>}
        <span>{reason}</span>
        {clock(next)}
      </Section>
    );
  };
  const done = finished.map((row) => (
    <Section key={row.job.id}><span className={row.tone === "failed" ? "text-red-300" : "text-emerald-300"}>{name(row)} {row.phase}</span></Section>
  ));

  return [
    <>{who}{pairs("full")}{done}{queued("full")}</>,
    <>{who}{pairs("medium")}{done}{queued("medium")}</>,
    <>{pairs("medium")}{done}{queued("medium")}</>,
    <>{pairs("short")}{done}{queued("medium")}</>,
    <>{who}{counts}{longest("medium")}{done}{queued("medium")}</>,
    <>{counts}{longest("medium")}{queued("medium")}</>,
    <>{longest("full")}{queued("medium")}</>,
    <>{longest("medium")}{queued("medium")}</>,
    <>{longest("short")}{queued("short")}</>,
    // One of the two still fits: work held for a person or a slot, else the clock.
    next ? queued("short") : longest("short"),
    null,
  ];
}

/** Shows the richest summary that fits its parent, which clips its overflow. */
export function OpsJobsOverview({ rows, now }: { rows: readonly OpsStripRow[]; now: number }) {
  // Always mounted, so the parent is reachable from the first layout effect on.
  const ref = useRef<HTMLSpanElement | null>(null);
  const requester = useOpsRequester();
  const options = summaries(rows, now, requester);
  const [width, setWidth] = useState(0);
  // Measure again when the width, the jobs or a clock's length changes, not on every tick.
  const key = JSON.stringify([width, rows.map((row) => [row.job.id, row.phase, row.error, opsRowElapsed(row, now).replace(/\d/g, "0")])]);
  const [fit, setFit] = useState({ key, level: 0 });
  const level = Math.min(fit.key === key ? fit.level : 0, options.length - 1);

  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Before paint, and on each clock tick, so late fonts and bot names are caught too.
  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (el && level < options.length - 1 && el.scrollWidth > el.clientWidth) setFit({ key, level: level + 1 });
  }, [key, level, options.length, now]);

  const truncates = rows.length === 1 && level === options.length - 1;
  return (
    <span
      ref={ref}
      data-ops-overview={level}
      className={`flex flex-1 items-center gap-2 text-label font-normal text-[#c4d4e9] @min-[520px]:justify-evenly @min-[520px]:gap-3 @min-[1800px]:text-body ${truncates ? "min-w-0" : "min-w-max"}`}
    >
      {options[level]}
    </span>
  );
}
