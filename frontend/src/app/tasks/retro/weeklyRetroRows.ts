// TASK-3960: turns the weekly retro's groups into sortable table rows.
// Null stays "not reported" throughout: it shows a dash, has no bar, and sorts last.
import { addAmounts, largerOf, type PricedKind, type Spend } from "@/lib/usageSpend";
import { RETRO_METRICS, tokenTotal, type RetroTotals, type WeeklyRetro } from "@/lib/taskRetro";

export type SortMetric = "cost" | "tokens" | "turns" | "requests";
export const SORT_METRICS: { key: SortMetric; label: string }[] = [
  { key: "cost", label: "Cost" },
  { key: "tokens", label: "Tokens" },
  { key: "turns", label: "Turns" },
  { key: "requests", label: "Requests" },
];
export type Sort<K = SortMetric> = { metric: K; descending: boolean };
/** A new column starts at its largest value; the same column again flips the order. */
export const nextSort = <K,>(sort: Sort<K> | null, metric: K): Sort<K> =>
  ({ metric, descending: metric === sort?.metric ? !sort.descending : true });
/** Null is last in both directions. */
export function sortByValue<T>(items: readonly T[], of: (item: T) => number | null, descending: boolean): T[] {
  return [...items].sort((a, b) => {
    const x = of(a); const y = of(b);
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return descending ? y - x : x - y;
  });
}

/** What a token total is made of, and its colors. */
export const TOKEN_KINDS = [
  { key: "cache_read_tokens", label: "Cache reads", color: "#4ad6c3" },
  { key: "cache_write_tokens", label: "Cache writes", color: "#4b9dff" },
  { key: "fresh_input_tokens", label: "Fresh input", color: "#a895ff" },
  { key: "output_tokens", label: "Output", color: "#ffb978" },
] as const;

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

export const sortRows = (rows: RetroRow[], { metric, descending }: Sort): RetroRow[] =>
  sortByValue(rows, (row) => metricOf(row.totals, metric), descending);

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

/** One line of a table, as its cost graph sees it. */
export type CostItem = { key: string; label: string; spend: Spend };
/** `share` is of each kind's own total, and null where it has no amount of that kind. */
export type CostSlice = { key: string | null; label: string; color: string; share: Spend };
const SLICE_COLORS = ["#40bff4", "#aa94ff", "#50dbbf", "#ffb97b"];
const REST_COLOR = "#8496b8";
/** A table's rows for its two rings, each row one color and place in both, the largest share of either
 *  first. Past five, the smallest are "Other", which has no key. */
export function costSlices(items: readonly CostItem[]): CostSlice[] {
  const total = (own: readonly CostItem[]): Spend => own.reduce<Spend>((sum, { spend }) =>
    ({ api: addAmounts(sum.api, spend.api), subscription: addAmounts(sum.subscription, spend.subscription) }), { api: null, subscription: null });
  const whole = total(items);
  const shares = (spend: Spend): Spend =>
    ({ api: shareOf(spend.api, whole.api), subscription: shareOf(spend.subscription, whole.subscription) });
  const ranked = items.map((item) => ({ item, share: shares(item.spend) }))
    .filter(({ share }) => (largerOf(share) ?? 0) > 0)
    .sort((a, b) => largerOf(b.share)! - largerOf(a.share)!);
  const own = ranked.length > SLICE_COLORS.length + 1 ? ranked.slice(0, SLICE_COLORS.length) : ranked;
  const rest = ranked.slice(own.length);
  return [
    ...own.map(({ item, share }, i) => ({ key: item.key, label: item.label, color: SLICE_COLORS[i] ?? REST_COLOR, share })),
    ...(rest.length ? [{ key: null, label: "Other", color: REST_COLOR, share: shares(total(rest.map(({ item }) => item))) }] : []),
  ];
}
/** The ring itself, as a CSS gradient. */
export function ringOf(slices: readonly CostSlice[], kind: PricedKind): string {
  let at = 0;
  const parts = slices.map(({ color, share }) => `${color} ${at}% ${at += share[kind] ?? 0}%`);
  return at ? `conic-gradient(${parts.join(",")})` : "#324568";
}
export const costItem = (row: RetroRow): CostItem => ({ key: row.key, label: row.label, spend: row.totals.spend });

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
/** Calendar days as "Dec 21–27, 2026", spelling out the month and year only where the ends differ. */
export function dateRange(from: string, to: string): string {
  const a = new Date(from); const b = new Date(to);
  const text = (d: Date) => d.toLocaleDateString("en-US", DAY_FORMAT);
  const sameYear = a.getUTCFullYear() === b.getUTCFullYear();
  if (!sameYear) return `${text(a)}, ${a.getUTCFullYear()} – ${text(b)}, ${b.getUTCFullYear()}`;
  if (from.slice(0, 10) === to.slice(0, 10)) return `${text(a)}, ${a.getUTCFullYear()}`;
  const end = a.getUTCMonth() === b.getUTCMonth() ? String(b.getUTCDate()) : ` ${text(b)}`;
  return `${text(a)}${end.startsWith(" ") ? " –" : "–"}${end}, ${b.getUTCFullYear()}`;
}
/** "Dec 28, 6:50 PM – Dec 29, 6:50 PM EST": exact times, on the reader's own clock. */
export function timeRange(from: string, to: string, timeZone?: string): string {
  const format = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone } as const;
  return `${new Date(from).toLocaleString("en-US", format)} – ${new Date(to).toLocaleString("en-US", { ...format, timeZoneName: "short" })}`;
}
/** "EST": what the reader's own clock is called on that day. */
export const zoneName = (day: string, timeZone?: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(new Date(`${day}T12:00:00Z`))
    .find((part) => part.type === "timeZoneName")?.value ?? "";
