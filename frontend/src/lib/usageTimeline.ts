/** TASK-4821: task tokens over time, from the same turns as the page's totals, so the bars add up to them. */
import { retroTotals, tokenTotal, type RetroTurn } from "./taskRetro";
import { dayStart, localDay, shiftDay } from "./viewerTimeZone";

const HOUR = 3_600_000;

/** Half-open [start, end). `tokens` is null when its turns reported none. */
export type TimelinePoint = { start: string; end: string; tokens: number | null };
export type UsageTimeline = {
  unit: "hour" | "day";
  /** When the figures were read. Time after it hasn't happened, which is not the same as no use. */
  asOf: string;
  points: TimelinePoint[];
};

/** Equal hours for a day or less (a local day is 23 to 25 of them), otherwise days on `timeZone`'s calendar. */
function edgesOf(start: number, end: number, timeZone: string): Pick<UsageTimeline, "unit"> & { edges: number[] } {
  const edges = [start];
  if (end - start <= 25 * HOUR) {
    for (let at = start + HOUR; at < end; at += HOUR) edges.push(at);
    return { unit: "hour", edges: [...edges, end] };
  }
  for (let day = shiftDay(localDay(start, timeZone), 1); dayStart(day, timeZone) < end; day = shiftDay(day, 1)) {
    edges.push(dayStart(day, timeZone));
  }
  return { unit: "day", edges: [...edges, end] };
}

export function usageTimeline(turns: readonly RetroTurn[], start: string, end: string, timeZone: string, now = Date.now()): UsageTimeline {
  const { unit, edges } = edgesOf(Date.parse(start), Date.parse(end), timeZone);
  const buckets: RetroTurn[][] = edges.slice(1).map(() => []);
  for (const turn of turns) {
    const at = Date.parse(turn.created_at);
    buckets[edges.findIndex((edge, i) => at >= edge && at < edges[i + 1])]?.push(turn);
  }
  return {
    unit, asOf: new Date(now).toISOString(),
    points: buckets.map((own, i) => ({
      start: new Date(edges[i]).toISOString(), end: new Date(edges[i + 1]).toISOString(),
      tokens: own.length ? tokenTotal(retroTotals(own)) : 0,
    })),
  };
}
