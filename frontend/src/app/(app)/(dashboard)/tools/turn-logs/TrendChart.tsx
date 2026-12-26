import type { ContextTrendSnapshot } from "@/app/tools/api";
import { trendSegments, trendTotal } from "./contextTrend";
import { toEpochMs } from "@/lib/dates";

const number = (value: number) => value.toLocaleString();
const shortDate = (value: string) => new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
}).format(new Date(toEpochMs(value) ?? NaN));

const dayKey = (value: string) => new Date(toEpochMs(value) ?? NaN).toDateString();
const clockTime = (value: string) => new Intl.DateTimeFormat(undefined, {
  hour: "2-digit", minute: "2-digit", hourCycle: "h23", // fits the 48px column
}).format(new Date(toEpochMs(value) ?? NaN));

/**
 * One fixed-width column per snapshot, newest on the right (TASK-1595): a
 * lone snapshot reads as one bar, not a highlighted box the chart's width.
 * A labelled gap marks where older data is missing (TASK-1677), so blank
 * space never reads as "no sessions". The date shows once per day; every bar
 * shows its time, so several starts on one day stay distinguishable.
 */
export function TrendColumns({ series, selectedId, onSelect, gap = null }: {
  series: readonly ContextTrendSnapshot[]; selectedId: string | undefined; onSelect: (row: ContextTrendSnapshot) => void;
  gap?: string | null;
}) {
  const maxTokens = Math.max(1, ...series.map(trendTotal));
  return <div className="flex h-[184px] w-max min-w-full items-end justify-end gap-1.5">
    {gap && <div data-trend-gap className="flex h-full min-w-20 flex-1 shrink-0 items-center justify-center rounded-md border border-dashed border-white/20 bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(255,255,255,0.03)_6px_12px)] px-1.5 text-center text-caption leading-snug text-white/55">
      {gap}
    </div>}
    {series.map((row, index) => {
      const newDay = index === 0 || dayKey(series[index - 1].created_at) !== dayKey(row.created_at);
      const segments = trendSegments(row);
      const total = trendTotal(row);
      const active = row.turn_id === selectedId;
      return <button key={row.turn_id} type="button" onClick={() => onSelect(row)}
        aria-pressed={active}
        aria-label={`${shortDate(row.created_at)}, ${row.session_start} start, ${number(total)} category tokens`}
        className={`flex h-full w-12 shrink-0 flex-col items-center justify-end gap-1 rounded-md px-1 pb-0.5 focus-visible:outline-2 focus-visible:outline-cyan-300 ${active ? "bg-white/[0.08]" : "hover:bg-white/[0.05]"}`}>
        <span className="font-mono text-caption tabular-nums text-white/70">{Math.round(total / 1000)}k</span>
        <span className="flex w-7 flex-col-reverse overflow-hidden rounded-t-[3px] bg-slate-800" style={{ height: `${Math.max(2, total / maxTokens * 136)}px` }} aria-hidden="true">
          {segments.map((item) => <span key={item.name} className={`context-breakdown-mark context-breakdown-${item.color} min-h-px w-full basis-0`}
            style={{ flexGrow: item.tokens }} />)}
        </span>
        <span className="flex flex-col items-center text-caption leading-tight tabular-nums text-white/55">
          <span className={newDay ? "text-white/70" : "invisible"}>{new Date(toEpochMs(row.created_at) ?? NaN).toLocaleDateString(undefined, { month: "numeric", day: "numeric" })}</span>
          <span>{clockTime(row.created_at)}</span>
        </span>
      </button>;
    })}
  </div>;
}
