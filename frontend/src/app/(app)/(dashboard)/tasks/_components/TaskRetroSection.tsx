import { useId, useState, type ReactNode } from "react";
import { ViewTabPanel, ViewTabs } from "@/lib/ui/ViewTabs";
import { useTaskRetro } from "@/app/tasks/retro/useTaskRetro";
import { GPT_CACHE_COST_NOTE, RETRO_BUTTON, retroCoverageNote } from "@/app/tasks/retro/RetroView";
import { PriceLegend, Prices } from "@/app/tasks/retro/prices";
import type { RetroMetric, RetroSummary, RetroTotals, TaskRetro } from "@/lib/taskRetro";
import { formatWorkTime } from "@/lib/format";
import { busyClick } from "@/lib/pressFeedback";

/* TASK-2084: popup-only compact retro. The /tasks/usage dashboard keeps RetroView's shared stack. */
const num = (n: number | null) => n === null ? "Unmeasured" : n.toLocaleString(undefined, { maximumFractionDigits: 0 });
const pct = (n: number | null) => n === null ? "Unavailable" : `${n.toFixed(1)}%`;
function Tile({ label, value, sub }: { label: string; value: ReactNode; sub: ReactNode }) {
  return <div className="min-w-0 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2">
    <dt className="text-body leading-5 text-white/65">{label}</dt>
    <dd className="mt-0.5 break-words text-lg font-semibold tabular-nums text-white">{value}</dd>
    {sub && <dd className="mt-1 text-body leading-5 text-white/60">{sub}</dd>}
  </div>;
}
function Chip({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "warn" }) {
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-body leading-5 ${tone === "warn" ? "border-amber-300/30 bg-amber-300/[0.06] text-amber-100/90" : "border-white/12 bg-white/[0.04] text-white/75"}`}>{children}</span>;
}

function Summary({ retro }: { retro: TaskRetro }) {
  const m = retro.totals.metrics;
  const a = retro.attribution;
  return <div className="@container space-y-3">
    <PriceLegend />
    <dl className="grid grid-cols-2 gap-2 @sm:grid-cols-4">
      <Tile label="Cost" value={<Prices spend={retro.totals.spend} missing="Unmeasured" />}
        sub={retroCoverageNote(m.cost_usd.measured, retro.totals.turns)} />
      <Tile label="Agent turns" value={num(retro.totals.turns)}
        sub={a.assigned < a.candidates ? `${a.assigned}/${a.candidates} attributed` : null} />
      <Tile label="Model requests" value={num(m.model_requests.value)}
        sub={retroCoverageNote(m.model_requests.measured, retro.totals.turns)} />
      <Tile label="Weekly quota · est." value={retro.quota.estimatedPct === null ? "Unavailable" : `${retro.quota.estimatedPct.toFixed(2)} pp`}
        sub={retro.quota.asOf ? `to ${new Date(retro.quota.asOf).toLocaleDateString()} cutoff` : "no snapshot"} />
    </dl>
    {m.cost_usd.value !== null && <p className="text-body leading-5 text-white/65">{GPT_CACHE_COST_NOTE}</p>}
    <div className="flex flex-wrap gap-1.5">
      <Chip>Measured subtotals</Chip>
      <Chip>Missing ≠ $0</Chip>
      {a.missingLinkedTurns > 0 && <Chip tone="warn">{a.missingLinkedTurns} linked turns lack usage</Chip>}
      {retro.warnings.length > 0 && <Chip tone="warn">{retro.warnings.length} measurement {retro.warnings.length === 1 ? "note" : "notes"}</Chip>}
    </div>
  </div>;
}

const USAGE_ROWS: Array<[RetroMetric, string]> = [
  ["fresh_input_tokens", "Fresh input"], ["cache_read_tokens", "Cache read"],
  ["cache_write_tokens", "Cache write"], ["output_tokens", "Output"],
];
/* Dense label/value cell for the Overview grid. */
function Stat({ label, value, note }: { label: string; value: ReactNode; note?: string | null }) {
  const muted = value === "Unavailable" || value === "Unmeasured";
  return <div className="min-w-0">
    <dt className="truncate text-caption text-white/55">{label}</dt>
    <dd className={`text-body font-medium tabular-nums ${muted ? "text-white/45" : "text-white/90"}`}>{value}</dd>
    {note && <dd className="text-caption tabular-nums text-white/50">{note}</dd>}
  </div>;
}
function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="min-w-0">
    <h4 className="mb-1.5 text-caption font-semibold uppercase tracking-wide text-white/60">{title}</h4>
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 @[28rem]:grid-cols-4">{children}</dl>
  </section>;
}

function OverviewPanel({ retro }: { retro: TaskRetro }) {
  const t = retro.totals; const p = retro.process;
  return <div className="@container space-y-4">
    <Group title="Usage">
      {USAGE_ROWS.map(([key, label]) => <Stat key={key} label={label} value={num(t.metrics[key].value)}
        note={retroCoverageNote(t.metrics[key].measured, t.turns)} />)}
      <Stat label="Cache reuse" value={pct(t.cacheReadPct)} />
    </Group>
    <Group title="Timings">
      <Stat label="Dispatch → first turn" value={formatWorkTime(p.dispatchToWorkMs)} />
      <Stat label="First turn → REVIEW" value={formatWorkTime(p.workToReviewMs)} />
      <Stat label="REVIEW → completed" value={formatWorkTime(p.reviewToCompletionMs)} />
      <Stat label="Created → completed" value={formatWorkTime(p.lifetimeMs)} />
    </Group>
    <Group title="Recorded events">
      <Stat label="Reviews / rechecks" value={`${p.reviewRounds} / ${p.rechecks}`} />
      <Stat label="Review decisions" value={p.reviewDecisions} />
      <Stat label="Change requests" value={p.changeRequests} />
      <Stat label="Findings / fixed" value={`${p.findings} / ${p.fixedFindings}`} />
      <Stat label="Fix cycles" value={p.fixCycles ?? "Unavailable"} />
      <Stat label="Reopens" value={p.reopens} />
      <Stat label="Inter-bot messages" value={p.messages ?? "Unavailable"} />
      <Stat label="Gate attempts" value="Unavailable" />
    </Group>
  </div>;
}

const rowGaps = (t: RetroTotals) => (["cost_usd", "fresh_input_tokens", "output_tokens", "model_requests"] as const)
  .filter((k) => t.metrics[k].measured < t.turns)
  .map((k) => `${{ cost_usd: "$", fresh_input_tokens: "in", output_tokens: "out", model_requests: "req" }[k]} ${t.metrics[k].measured}/${t.turns}`);
function GroupTable({ label, groups }: { label: string; groups: RetroSummary["byBot"] }) {
  const th = "px-2 py-1 text-right font-medium text-white/55";
  return <div className="min-w-0">
    <h4 className="mb-1 text-caption font-semibold uppercase tracking-wide text-white/60">{label}</h4>
    {!groups.length ? <p className="text-caption text-white/65">No attributed turns.</p> : <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-caption tabular-nums">
        <thead><tr className="border-b border-white/10">
          <th className="py-1 pr-2 text-left font-medium text-white/55">Name</th>
          <th className={th}>$</th><th className={th}>Turns</th><th className={th}>Req</th>
          <th className={th}>In</th><th className={th}>Cache</th><th className="py-1 pl-2 text-right font-medium text-white/55">Out</th>
        </tr></thead>
        <tbody className="divide-y divide-white/5">{groups.map(({ key, totals: t }) => {
          const mm = t.metrics;
          const gaps = rowGaps(t);
          return <tr key={key}>
            <td className="py-1 pr-2 text-left text-white/90">{key}{gaps.length > 0 && <span className="ml-1 text-amber-200/80" aria-hidden="true">*</span>}</td>
            <td className="px-2 py-1 text-right font-semibold text-white"><Prices spend={t.spend} missing="Unmeasured" /></td>
            <td className="px-2 py-1 text-right text-white/75">{t.turns}</td>
            <td className="px-2 py-1 text-right text-white/75">{num(mm.model_requests.value)}</td>
            <td className="px-2 py-1 text-right text-white/75">{num(mm.fresh_input_tokens.value)}</td>
            <td className="px-2 py-1 text-right text-white/75">{num(mm.cache_read_tokens.value)}</td>
            <td className="py-1 pl-2 text-right text-white/75">{num(mm.output_tokens.value)}</td>
          </tr>;
        })}</tbody>
      </table>
      {groups.map(({ key, totals: t }) => {
        const gaps = rowGaps(t);
        return gaps.length > 0 && <p key={key} className="mt-1 text-caption tabular-nums text-white/50">* {key}: measured {gaps.join(" · ")} turns</p>;
      })}
    </div>}
  </div>;
}

function NotesPanel({ retro }: { retro: TaskRetro }) {
  const q = retro.quota;
  const cw = retro.totals.metrics.cache_write_tokens;
  return <div className="space-y-3 text-body leading-6 text-white/75">
    <div className="rounded-lg border border-white/10 bg-white/[0.02] p-3">
      <h4 className="font-semibold text-white/85">Claude weekly quota share · estimate</h4>
      <p className="mt-1">{q.reason}</p>
      {q.asOf && <p className="mt-1 text-white/65">Quota week {q.start?.slice(0, 10)}–{q.end?.slice(0, 10)} · snapshot {new Date(q.asOf).toLocaleString()} · basis $ coverage {pct(q.pricedCoverage)}</p>}
    </div>
    <ul className="list-disc space-y-2 pl-5">
      {retro.warnings.map((w) => <li key={w}>{w}</li>)}
      <li>Measured subtotals only. Missing usage is not $0. Each metric shows its own coverage.</li>
      <li>Known-attribution coverage {pct(retro.attribution.coverage)}: {retro.attribution.assigned}/{retro.attribution.candidates} candidate turns{retro.attribution.missingLinkedTurns > 0 && `; ${retro.attribution.missingLinkedTurns} exact links without matching usage turns`}.</li>
      <li>Roles marked "inferred" come from current bot tags, not the tags at the time of the turn.</li>
      <li>Fresh input includes cache creation. Cache writes are a subset: {num(cw.value)} tokens, {pct(cw.coverage)} coverage. Resident context is never summed as cumulative spend.</li>
      <li>Quota estimate uses only the recorded quota week through its snapshot cutoff, not lifetime task spend or a calendar-week denominator. Historical snapshots are not invented.</li>
      <li>Process counts reflect recorded metadata, not proof all historical events were captured. Missing lifecycle timestamps stay unavailable.</li>
    </ul>
  </div>;
}

const TABS = ["Overview", "Breakdown", "Notes"] as const;
type Tab = typeof TABS[number];
export function TaskRetroBody({ retro, initialTab = "Overview" }: { retro: TaskRetro; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const idBase = `retro${useId().replace(/:/g, "")}`;
  const items = TABS.map((t) => ({ key: t, label: t, count: t === "Notes" && retro.warnings.length > 0 ? retro.warnings.length : null }));
  return <div className="space-y-4">
    <Summary retro={retro} />
    <div>
      <ViewTabs label="Retro details" idBase={idBase} items={items} value={tab} onChange={setTab} />
      <ViewTabPanel idBase={idBase} value={tab}>
        <div className="pt-3">
          {tab === "Overview" && <OverviewPanel retro={retro} />}
          {tab === "Breakdown" && <div className="space-y-4">
            <GroupTable label="By bot" groups={retro.byBot} />
            <GroupTable label="By role · inferred where noted" groups={retro.byRole} />
          </div>}
          {tab === "Notes" && <NotesPanel retro={retro} />}
        </div>
      </ViewTabPanel>
    </div>
  </div>;
}

export default function TaskRetroSection({ taskRef }: { taskRef: string }) {
  const query = useTaskRetro(taskRef);
  return <section data-jump-pending={query.isPending ? "Cost & process retro" : undefined} data-task-jump={query.data ? "Cost & process retro" : undefined} aria-label="Task cost and process retro" className="min-w-0 rounded-xl border border-cyan-200/15 bg-cyan-200/[0.02] p-4">
    <header className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
      <h3 className="text-base font-semibold tracking-wide text-white/95">Cost & process retro</h3>
      <p className="text-body text-white/55">Deterministic ledger · lifetime task work</p>
    </header>
    {query.isPending && <p role="status" className="text-body text-white/75">Loading recorded usage…</p>}
    {query.error && <div role="status" className="space-y-3">
      <p className="text-body leading-6 text-white/80">{query.error.message}</p>
      <button type="button" className={RETRO_BUTTON} onClick={(event) => busyClick(event, () => query.refetch())}>Retry retro</button>
    </div>}
    {query.data && <TaskRetroBody retro={query.data} />}
  </section>;
}
