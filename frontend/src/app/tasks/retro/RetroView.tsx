import type { ReactNode } from "react";
import type { RetroSummary, RetroTotals, TaskRetro } from "@/lib/taskRetro";

export const GPT_CACHE_COST_NOTE = "GPT subscription estimates using base rates exclude the cache-write premium.";

export const RETRO_BUTTON = "min-h-11 rounded-lg border border-white/15 px-3 text-body text-white/85 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-40";
const number = (n: number | null) => n === null ? "Unmeasured" : n.toLocaleString(undefined, { maximumFractionDigits: 0 });
export const retroMoney = (n: number | null) => n === null ? "Unmeasured"
  : n > 0 && n < 0.01 ? "<$0.01"
  : n.toLocaleString(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Coverage as text, only when some turns are missing the metric; full coverage says nothing. */
export const retroCoverageNote = (measured: number, turns: number) =>
  measured < turns ? `${measured}/${turns} turns measured` : null;
const pct = (n: number | null) => n === null ? "Unavailable" : `${n.toFixed(1)}%`;

function Metric({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return <div className="min-w-0 border-l-2 border-cyan-300/30 pl-3">
    <dt className="text-body leading-5 text-white/70">{label}</dt>
    <dd className="mt-1 break-words text-xl font-semibold tabular-nums text-white">{value}</dd>
    {detail && <dd className="mt-1 text-body leading-5 text-white/65">{detail}</dd>}
  </div>;
}
export function UsageLedger({ totals }: { totals: RetroTotals }) {
  const metric = (key: keyof RetroTotals["metrics"], label: string, money = false) => {
    const m = totals.metrics[key];
    return <Metric key={key} label={label} value={money ? retroMoney(m.value) : number(m.value)}
      detail={retroCoverageNote(m.measured, totals.turns)} />;
  };
  return <dl className="grid gap-x-6 gap-y-5 [grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr))]">
    {metric("cost_usd", "API-equivalent USD", true)}
    {metric("fresh_input_tokens", "Fresh input")}
    {metric("cache_read_tokens", "Cache read")}
    {metric("output_tokens", "Output")}
    {metric("model_requests", "Model requests")}
    <Metric label="Agent turns" value={number(totals.turns)}
      detail={`Cache reuse ${pct(totals.cacheReadPct)} of measured input`} />
  </dl>;
}
export function RetroBreakdown({ label, groups }: { label: string; groups: RetroSummary["byBot"] }) {
  return <div className="min-w-0">
    <h4 className="mb-2 text-body font-semibold text-white/85">{label}</h4>
    {!groups.length && <p className="text-body text-white/65">No attributed turns.</p>}
    <ul className="divide-y divide-white/10">
      {groups.map(({ key, totals }) => <li key={key} className="grid gap-1 py-3">
        <span className="break-words text-body font-medium text-white/90">{key}</span>
        <span className="text-body leading-6 tabular-nums text-white/75">
          {retroMoney(totals.metrics.cost_usd.value)} · {totals.turns} turns · {number(totals.metrics.model_requests.value)} requests
        </span>
        <span className="text-body leading-6 text-white/65">
          Fresh {number(totals.metrics.fresh_input_tokens.value)} · cache {number(totals.metrics.cache_read_tokens.value)} · out {number(totals.metrics.output_tokens.value)}
          <br />$ coverage {pct(totals.metrics.cost_usd.coverage)} · input coverage {pct(totals.metrics.fresh_input_tokens.coverage)}
          <br />Output coverage {pct(totals.metrics.output_tokens.coverage)} · request coverage {pct(totals.metrics.model_requests.coverage)}
        </span>
      </li>)}
    </ul>
  </div>;
}
export function RetroSummaryView({ retro, warnings }: { retro: RetroSummary; warnings: string[] }) {
  return <div className="space-y-6">
    <div className="space-y-2">
      <p className="text-body leading-6 text-white/85">
        <strong className="font-semibold text-cyan-200">{pct(retro.attribution.coverage)} known-attribution coverage</strong>
        {" · "}{retro.attribution.assigned}/{retro.attribution.candidates} candidate turns
        {retro.attribution.missingLinkedTurns > 0 && ` · ${retro.attribution.missingLinkedTurns} exact links without matching usage turns`}
      </p>
      <div className="h-1 overflow-hidden rounded bg-white/10" aria-hidden="true">
        <div className="h-full bg-cyan-300/70" style={{ width: `${retro.attribution.coverage ?? 0}%` }} />
      </div>
      <p className="text-body leading-6 text-white/65">Measured subtotals only. Missing usage is not $0. Each metric shows its own coverage.</p>
    </div>
    <UsageLedger totals={retro.totals} />
    {retro.totals.metrics.cost_usd.value !== null && <p className="text-body leading-6 text-white/65">
      {GPT_CACHE_COST_NOTE} Amounts are not subscription charges.
    </p>}
    <div className="grid gap-6 [grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr))]">
      <RetroBreakdown label="By bot" groups={retro.byBot} />
      <RetroBreakdown label="By role · inferred where noted" groups={retro.byRole} />
    </div>
    <div className="rounded-lg border border-white/10 bg-white/[0.02] p-3">
      <h4 className="text-body font-semibold text-white/85">Claude weekly quota share · estimate</h4>
      <p className="mt-1 text-lg font-semibold tabular-nums text-white">
        {retro.quota.estimatedPct === null ? "Unavailable" : `${retro.quota.estimatedPct.toFixed(2)} percentage points`}
      </p>
      <p className="mt-1 text-body leading-6 text-white/70">{retro.quota.reason}</p>
      {retro.quota.asOf && <p className="mt-2 text-body leading-6 text-white/65">
        Quota week {retro.quota.start?.slice(0, 10)}–{retro.quota.end?.slice(0, 10)} · snapshot {new Date(retro.quota.asOf).toLocaleString()}
        {" · "}basis $ coverage {pct(retro.quota.pricedCoverage)}
      </p>}
    </div>
    <details className="text-body leading-6 text-white/70">
      <summary className="flex min-h-11 cursor-pointer items-center rounded font-medium text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">Measurement notes & limitations</summary>
      <ul className="mt-2 list-disc space-y-2 pl-5">
        {warnings.map((w) => <li key={w}>{w}</li>)}
        <li>Fresh input includes cache creation. Cache writes are a subset: {number(retro.totals.metrics.cache_write_tokens.value)} tokens, {pct(retro.totals.metrics.cache_write_tokens.coverage)} coverage. Resident context is never summed as cumulative spend.</li>
        <li>Quota estimate uses only the recorded quota week through its snapshot cutoff, not lifetime task spend or a calendar-week denominator. Historical snapshots are not invented.</li>
      </ul>
    </details>
  </div>;
}
function duration(ms: number | null) {
  if (ms === null) return "Unavailable";
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
export function ProcessLedger({ process: p }: { process: TaskRetro["process"] }) {
  const rows = [
    ["Dispatch → first turn", duration(p.dispatchToWorkMs)], ["First turn → task REVIEW", duration(p.workToReviewMs)],
    ["Task REVIEW → completed", duration(p.reviewToCompletionMs)], ["Created → completed", duration(p.lifetimeMs)],
    ["Initial reviews / rechecks", `${p.reviewRounds} / ${p.rechecks}`], ["Review decisions", p.reviewDecisions],
    ["Change requests", p.changeRequests], ["Findings / fixed", `${p.findings} / ${p.fixedFindings}`],
    ["Recorded fix cycles", p.fixCycles ?? "Unavailable"], ["Reopens", p.reopens],
    ["Task-indexed inter-bot messages", p.messages ?? "Unavailable"], ["Gate attempts", "Unavailable"],
  ];
  return <section className="border-t border-white/10 pt-5">
    <h4 className="mb-3 text-body font-semibold text-white/85">Process · recorded events</h4>
    <dl className="grid gap-x-6 gap-y-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr))]">
      {rows.map(([label, value]) => <div key={label} className="text-body leading-6">
        <dt className="text-white/65">{label}</dt><dd className="font-medium tabular-nums text-white/90">{value}</dd>
      </div>)}
    </dl>
    <p className="mt-3 text-body leading-6 text-white/65">Counts reflect recorded metadata, not proof all historical events were captured. Missing lifecycle timestamps stay unavailable.</p>
  </section>;
}
