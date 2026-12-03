import { retroQueryString, useRetroView } from "@/app/tasks/retro/retroFilters";
import { useWeeklyRetro } from "@/app/tasks/retro/useTaskRetro";
import { RETRO_BUTTON, RetroSummaryView, UsageLedger, retroMoney } from "@/app/tasks/retro/RetroView";
import { withTaskModalParam } from "@/app/tasks/taskModalUrl";
import { Link } from "react-router-dom";

/** A coverage percentage, or "Unavailable" without a stray "%". */
const coveragePct = (value: number | null | undefined) => (value == null ? "Unavailable" : `${value.toFixed(1)}%`);

export default function WeeklyRetroPage() {
  // TASK-2752: range, bots and roles come from the URL; the header row (RetroControls) sets them.
  const { view } = useRetroView();
  const qs = retroQueryString(view);
  const query = useWeeklyRetro(qs);
  const scope = [
    view.bots.length ? `bots: ${view.bots.join(", ")}` : null,
    view.roles.length ? `role: ${view.roles.join(", ")}` : null,
  ].filter(Boolean).join(" · ");
  return <main className="mx-auto min-w-0 max-w-6xl space-y-6 px-4 py-6">
    <header className="space-y-3">
      <p className="text-body font-semibold uppercase tracking-[0.18em] text-cyan-200">Fleet ledger</p>
      <h1 className="text-2xl font-semibold text-white">Cost & efficiency</h1>
      <p className="max-w-3xl text-base leading-7 text-white/70">Work performed in the chosen days, not the lifetime costs of tasks finished in them. Whole UTC days. Only the selected user&apos;s visible fleet.</p>
      <p className="text-base font-medium tabular-nums text-white/90">
        {view.from} – {view.to} UTC{scope ? ` · ${scope}` : ""}
      </p>
    </header>
    {query.isPending && <p role="status" className="text-white/75">Loading the weekly ledger…</p>}
    {query.error && <div role="status" className="space-y-3">
      <p className="text-white/80">{query.error.message}</p>
      <button type="button" className={RETRO_BUTTON} onClick={() => void query.refetch()}>Retry weekly retro</button>
    </div>}
    {query.data && <>
      <section aria-label="Attributed weekly usage" className="rounded-xl border border-cyan-200/15 bg-cyan-200/[0.02] p-4">
        <RetroSummaryView retro={query.data} warnings={query.data.warnings} />
      </section>
      <section className="rounded-xl border border-white/10 p-4">
        <h2 className="mb-4 text-lg font-semibold text-white">Unattributed work · not charged to tasks</h2>
        <UsageLedger totals={query.data.unattributed} />
      </section>
      <section>
        <h2 className="text-lg font-semibold text-white">Tasks · highest measured cost first</h2>
        <p className="mt-1 text-body leading-6 text-white/65">Outliers are ordering, not a judgment. Partial measurement can change the ranking.</p>
        {!query.data.tasks.length && <p className="mt-4 text-white/75">No task-attributed work recorded for this range and filters.</p>}
        <ul className="mt-3 divide-y divide-white/10 rounded-xl border border-white/10 px-4">
          {query.data.tasks.map((task) => <li key={task.shortId} className="grid gap-2 py-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))]">
            <Link className="flex min-h-11 min-w-0 flex-col justify-center gap-1 rounded text-white/90 hover:text-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
              to={`/tasks/retro${withTaskModalParam(`?${qs}`, task.shortId)}`}>
              <span className="text-body font-semibold text-cyan-200">{task.shortId} · {task.status}</span>
              <span className="break-words text-base">{task.title}</span>
            </Link>
            <div className="text-body leading-7 tabular-nums text-white/80">
              <strong className="text-base text-white">{retroMoney(task.totals.metrics.cost_usd.value)}</strong>
              {" · "}{task.totals.turns} turns
              <br />$ coverage {coveragePct(task.totals.metrics.cost_usd.coverage)}
              {" · "}input coverage {coveragePct(task.totals.metrics.fresh_input_tokens.coverage)}
            </div>
          </li>)}
        </ul>
      </section>
    </>}
  </main>;
}
