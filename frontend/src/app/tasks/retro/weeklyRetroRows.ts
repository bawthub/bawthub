// TASK-3960: turns the weekly retro's groups into sortable table rows.
// Null stays "not reported" throughout: it shows a dash, has no bar, and sorts last.
import { addAmounts, largerOf, type PricedKind } from "@/lib/usageSpend";
import { RETRO_METRICS, type RetroMetric, type RetroTotals, type WeeklyRetro } from "@/lib/taskRetro";

export type SortMetric = "cost" | "tokens" | "turns" | "requests";
export const SORT_METRICS: { key: SortMetric; label: string }[] = [
  { key: "cost", label: "Cost" },
  { key: "tokens", label: "Tokens" },
  { key: "turns", label: "Turns" },
  { key: "requests", label: "Requests" },
];
export type Sort = { metric: SortMetric; descending: boolean };
/** A new column starts at its largest value; the same column again flips the order. */
export const nextSort = (sort: Sort, metric: SortMetric): Sort =>
  ({ metric, descending: metric === sort.metric ? !sort.descending : true });

/** Fresh input already includes cache writes, so writes are never added again. */
export const TOKEN_METRICS: RetroMetric[] = ["cache_read_tokens", "fresh_input_tokens", "output_tokens"];
export function tokenTotal(totals: RetroTotals): number | null {
  const known = TOKEN_METRICS.map((key) => totals.metrics[key].value).filter((v): v is number => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}
export function metricOf(totals: RetroTotals, metric: SortMetric): number | null {
  if (metric === "turns") return totals.turns;
  if (metric === "tokens") return tokenTotal(totals);
  if (metric === "cost") return largerOf(totals.spend);
  return totals.metrics.model_requests.value;
}

export type RetroRow = {
  key: string; label: string; totals: RetroTotals;
  /** Bot slug, for its icon. */
  bot?: string;
  /** Task reference, for its link. */
  task?: string;
};

export function sortRows(rows: RetroRow[], { metric, descending }: Sort): RetroRow[] {
  return [...rows].sort((a, b) => {
    const x = metricOf(a.totals, metric); const y = metricOf(b.totals, metric);
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return descending ? y - x : x - y;
  });
}

/** Percent of a total; null when either side is missing or the total is zero. */
export const shareOf = (value: number | null, whole: number | null) =>
  value === null || !whole ? null : 100 * value / whole;

/** Reuse only counts turns reporting both reads and fresh input. A side with no figure has no such
 *  turns; two figures combine only when every turn reports both, as the sums may otherwise not pair up. */
function mergedReuse(a: RetroTotals, b: RetroTotals, metrics: RetroTotals["metrics"], turns: number): number | null {
  if (a.cacheReadPct === null || b.cacheReadPct === null) return a.cacheReadPct ?? b.cacheReadPct;
  const { cache_read_tokens: read, fresh_input_tokens: fresh } = metrics;
  if (read.measured < turns || fresh.measured < turns) return null;
  return shareOf(read.value, read.value! + fresh.value!);
}

function addTotals(a: RetroTotals, b: RetroTotals): RetroTotals {
  const turns = a.turns + b.turns;
  const metrics = Object.fromEntries(RETRO_METRICS.map((key) => {
    const x = a.metrics[key]; const y = b.metrics[key];
    const measured = x.measured + y.measured;
    return [key, {
      value: x.value === null ? y.value : y.value === null ? x.value : x.value + y.value,
      measured, coverage: shareOf(measured, turns),
    }];
  })) as RetroTotals["metrics"];
  const spend = { api: addAmounts(a.spend.api, b.spend.api),
    subscription: addAmounts(a.spend.subscription, b.spend.subscription) };
  return { turns, metrics, cacheReadPct: mergedReuse(a, b, metrics, turns), spend };
}

/** Server role keys carry their source in brackets; one role from two sources is one row. */
export function roleRows(roles: WeeklyRetro["byRole"]): RetroRow[] {
  const rows = new Map<string, RetroRow>();
  for (const { key, totals } of roles) {
    const name = key.replace(/ \(.*\)$/, "");
    const seen = rows.get(name);
    rows.set(name, { key: name, label: name[0].toUpperCase() + name.slice(1),
      totals: seen ? addTotals(seen.totals, totals) : totals });
  }
  return [...rows.values()];
}
export const taskRow = (t: WeeklyRetro["tasks"][number]): RetroRow =>
  ({ key: t.shortId, label: t.title, totals: t.totals, task: t.shortId });

export type CostSlice = { label: string; cost: number; share: number; color: string;
  /** Where the slice starts and ends around the ring, 0-100. */
  from: number; to: number };
const SLICE_COLORS = ["#40bff4", "#aa94ff", "#50dbbf", "#8496b8", "#ffb97b"];
/** Each kind of cost by role, for its own ring. A role has one color and place in both; past five, the
 *  smallest are grouped as "Other". A kind no role has a cost in is an empty list. */
export function costSlices(roles: RetroRow[]): Record<PricedKind, CostSlice[]> {
  const ranked = sortRows(roles, { metric: "cost", descending: true }).filter((r) => (metricOf(r.totals, "cost") ?? 0) > 0);
  const max = SLICE_COLORS.length;
  const own = ranked.length <= max ? ranked : ranked.slice(0, max - 1);
  const rest = ranked.slice(own.length);
  const ring = (kind: PricedKind): CostSlice[] => {
    const costs = own.map((r) => ({ label: r.label, cost: r.totals.spend[kind] ?? 0 }));
    if (rest.length) costs.push({ label: "Other", cost: rest.reduce((sum, r) => sum + (r.totals.spend[kind] ?? 0), 0) });
    const whole = costs.reduce((sum, r) => sum + r.cost, 0);
    if (!whole) return [];
    const upTo = (n: number) => 100 * costs.slice(0, n).reduce((sum, r) => sum + r.cost, 0) / whole;
    return costs.map((r, i) => ({ ...r, share: 100 * r.cost / whole, color: SLICE_COLORS[i], from: upTo(i), to: upTo(i + 1) }));
  };
  return { api: ring("api"), subscription: ring("subscription") };
}

export const MISSING = "—";
export const count = (n: number | null) =>
  n === null ? MISSING : n.toLocaleString(undefined, { maximumFractionDigits: 0 });
/** 3.7B, 449M, 18.2K. */
export const compact = (n: number | null) => n === null ? MISSING
  : n.toLocaleString("en-US", { notation: "compact", maximumSignificantDigits: n >= 1e9 ? 2 : 3 });
export const plural = (n: number, noun: string) => `${count(n)} ${noun}${n === 1 ? "" : "s"}`;
/** One decimal at most. A part never rounds up to the whole, or a real amount down to nothing. */
export function percentText(value: number, whole = value === 100): string {
  if (value > 0 && value < 0.1) return "<0.1%";
  return `${whole ? 100 : Math.min(99.9, Math.round(value * 10) / 10)}%`;
}

const DAY_FORMAT = { month: "short", day: "numeric", timeZone: "UTC" } as const;
/** "Dec 21–27, 2026", spelling out the month and year only where the ends differ. */
export function dateRange(from: string, to: string): string {
  const a = new Date(from); const b = new Date(to);
  const text = (d: Date) => d.toLocaleDateString("en-US", DAY_FORMAT);
  const sameYear = a.getUTCFullYear() === b.getUTCFullYear();
  if (!sameYear) return `${text(a)}, ${a.getUTCFullYear()} – ${text(b)}, ${b.getUTCFullYear()}`;
  if (from.slice(0, 10) === to.slice(0, 10)) return `${text(a)}, ${a.getUTCFullYear()}`;
  const end = a.getUTCMonth() === b.getUTCMonth() ? String(b.getUTCDate()) : ` ${text(b)}`;
  return `${text(a)}${end.startsWith(" ") ? " –" : "–"}${end}, ${b.getUTCFullYear()}`;
}
export const utcMoment = (iso: string) => `${new Date(iso).toLocaleString("en-US", {
  ...DAY_FORMAT, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
})} UTC`;
