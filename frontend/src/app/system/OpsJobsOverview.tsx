"use client";

import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Clock3 } from "lucide-react";
import { groupByRepo, isTestRun, opsJobFacts, opsRowElapsed, sentence, type OpsStripRow } from "./opsStrip";
import { useOpsRequester } from "./useOpsRequester";

const startedAt = (row: OpsStripRow) => row.job.submitted_at
  ? new Date(row.job.submitted_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  : null;

const taskNumber = (card: string) => card.replace(/^TASK-/, "#");

/** The value every row shares, or null when they differ. */
function shared<T>(values: readonly T[]): T | null {
  return values.length > 0 && values.every((value) => value === values[0]) ? values[0] : null;
}

function Section({ children, waiting = false }: { children: ReactNode; waiting?: boolean }) {
  return (
    <span
      data-waiting={waiting ? "" : undefined}
      className={`flex shrink-0 items-center gap-2 border-l border-[#3a4d66] pl-2 @min-[520px]:pl-3.5 @min-[1800px]:gap-3 @min-[1800px]:pl-4 ${waiting ? "text-[#ffda83]" : ""}`}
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
    const { repo, what, suite, meta } = opsJobFacts(row);
    const started = startedAt(row);
    // One line about one job (TASK-4626): its name and clock always show, and
    // the facts after them drop off from the right.
    const facts = (items: ReactNode[]) => items.filter(Boolean).map((fact, index) => (
      <Fragment key={index}><span aria-hidden="true" className="text-[#93a9c7]">·</span><span className="flex shrink-0 items-center">{fact}</span></Fragment>
    ));
    const owner = [requester(row.requester)];
    const subject = [repo, suite && what, row.card && <span className="font-mono text-[#a7dafa]">{row.card}</span>];
    const extra = [...meta, started && `${row.waitingFor ? "Queued" : "Started"} ${started}`];
    return [[...owner, ...subject, ...extra], [...owner, ...subject], owner, []].map((items) => (
      <>
        <span className="min-w-0 truncate"><b className="font-semibold text-[#f5f9ff]">{suite ?? what}</b>{row.error && ` · ${row.error}`}</span>
        <span className="shrink-0 font-semibold tabular-nums text-[#f3f7ff]">{opsRowElapsed(row, now)}</span>
        {facts(items)}
      </>
    ));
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
  // Rows arrive oldest first.
  const oldest = running[0];
  const longest = (mode: "full" | "medium" | "short") => oldest && (
    <Section>Longest{mode === "full" && <> running {name(oldest)}</>}{mode !== "short" && oldest.card && <Ref>{oldest.card}</Ref>}{clock(oldest)}</Section>
  );
  // The strip's own chip says a call is waited for (CallWaitChip); here only which job it is.
  const next = waiting.find((row) => row.waitingFor === "call") ?? waiting[0];
  const queued = (mode: "full" | "medium" | "short") => {
    const forCall = next?.waitingFor === "call";
    if (!next || (forCall && mode === "short")) return null;
    const reason = forCall ? null : mode === "short" ? "In queue" : waiting.length > 1 ? "First in queue" : sentence(next.phase);
    return (
      <Section waiting>
        <Clock3 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        {mode === "full" && name(next)}
        {mode !== "short" && next.card && <Ref>{next.card}</Ref>}
        {reason && <span>{reason}</span>}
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
    // One of the two still fits: work held for a slot, else the clock.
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

  const single = rows.length === 1;
  const truncates = single && level === options.length - 1;
  return (
    <span
      ref={ref}
      data-ops-overview={level}
      className={`flex flex-1 items-center gap-2 font-normal text-[#c4d4e9] ${single ? "" : "text-label @min-[520px]:justify-evenly @min-[520px]:gap-3 @min-[1800px]:text-body"} ${truncates ? "min-w-0" : "min-w-max"}`}
    >
      {options[level]}
    </span>
  );
}
