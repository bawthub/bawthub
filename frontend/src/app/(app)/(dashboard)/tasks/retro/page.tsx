import { useSearchParams } from "react-router-dom";
import { useWeeklyRetro } from "@/app/tasks/retro/useTaskRetro";
import { RETRO_BUTTON, RetroSummaryView, UsageLedger, retroMoney } from "@/app/tasks/retro/RetroView";
import { withTaskModalParam } from "@/app/tasks/taskModalUrl";
import { Link } from "react-router-dom";

/** A coverage percentage, or "Unavailable" without a stray "%". */
const coveragePct = (value: number | null | undefined) => (value == null ? "Unavailable" : `${value.toFixed(1)}%`);

function monday(now: Date) {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}
export default function WeeklyRetroPage() {
  const [params, setParams] = useSearchParams();
  const current = monday(new Date());
  const input = params.get("week");
  const week = input && /^\d{4}-\d{2}-\d{2}$/.test(input) && Number.isFinite(Date.parse(input))
    && new Date(input).getUTCDay() === 1 ? input : current;
  const query = useWeeklyRetro(week);
  const move = (days: number) => {
    const date = new Date(`${week}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    setParams({ week: date.toISOString().slice(0, 10) });
  };
  return <main className="mx-auto min-w-0 max-w-6xl space-y-6 px-4 py-6">
    <header className="space-y-3">
      <p className="text-body font-semibold uppercase tracking-[0.18em] text-cyan-200">Fleet ledger</p>
      <h1 className="text-2xl font-semibold text-white">Weekly cost & efficiency</h1>
      <p className="max-w-3xl text-base leading-7 text-white/70">Work performed this week, not the lifetime costs of tasks completed this week. Monday–Monday, UTC. Only the selected user&apos;s visible fleet.</p>
      <nav aria-label="Choose retro week" className="flex flex-wrap items-center gap-2">
        <button type="button" className={RETRO_BUTTON} onClick={() => move(-7)}>Previous week</button>
        <span className="px-2 text-base font-medium tabular-nums text-white/90">Week of {week} UTC</span>
        <button type="button" className={RETRO_BUTTON} onClick={() => move(7)} disabled={week >= current}>Next week</button>
      </nav>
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
        {!query.data.tasks.length && <p className="mt-4 text-white/75">No task-attributed work recorded in this week.</p>}
        <ul className="mt-3 divide-y divide-white/10 rounded-xl border border-white/10 px-4">
          {query.data.tasks.map((task) => <li key={task.shortId} className="grid gap-2 py-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))]">
            <Link className="flex min-h-11 min-w-0 flex-col justify-center gap-1 rounded text-white/90 hover:text-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
              to={`/tasks/retro${withTaskModalParam(`?week=${week}`, task.shortId)}`}>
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
