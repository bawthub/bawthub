import type { SummaryItem } from "@/app/tools/api";
import type { DateSortDirection } from "@/app/tools/DateSortIndicator";
import { toEpochMs } from "@/app/(app)/(dashboard)/tools/_lib/dates";

/** Link target of the list, from Chat History and old summary links. */
export const SUMMARIES_ANCHOR = "summaries";

/** Old `/chat/history?focus=summaries` links, and Chat History's link here. */
export function memorySummariesHref(botId?: string | null): string {
  return `/bots/memory${botId ? `?bot=${encodeURIComponent(botId)}` : ""}#${SUMMARIES_ANCHOR}`;
}

export const msgCount = (n: number): string => `${n} msg${n === 1 ? "" : "s"}`;

export function visibleSummaries(items: SummaryItem[], filter: string, direction: DateSortDirection): SummaryItem[] {
  const needle = filter.trim().toLowerCase();
  const when = (s: SummaryItem) =>
    toEpochMs(s.session_end_time) ?? toEpochMs(s.timestamp) ?? toEpochMs(s.session_start_time) ?? Number.NEGATIVE_INFINITY;
  return items
    .filter((s) => !needle || [s.content, s.method, s.id].some((v) => v?.toLowerCase().includes(needle)))
    .sort((a, b) => (direction === "asc" ? when(a) - when(b) : when(b) - when(a)));
}

const parts = (ms: number, withDate: boolean, timeZone?: string) => new Intl.DateTimeFormat("en-US", {
  ...(withDate ? { month: "short", day: "numeric" } : {}), hour: "numeric", minute: "2-digit", hour12: true, timeZone,
}).format(ms);

/** "Dec 23, 9:14 AM – 11:02 AM"; the end repeats its date only on another day. */
export function formatTimeRange(start: unknown, end: unknown, timeZone?: string): string {
  const from = toEpochMs(start);
  const to = toEpochMs(end);
  if (from === null || to === null) {
    const only = from ?? to;
    return only === null ? "—" : parts(only, true, timeZone);
  }
  const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone });
  return `${parts(from, true, timeZone)} – ${parts(to, day(from) !== day(to), timeZone)}`;
}
