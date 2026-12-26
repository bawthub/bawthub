/**
 * User-controlled range of the Chat Timeline rail (TASK-971), pure.
 *
 * Whole-day dates are inclusive. Custom ranges may add local HH:MM endpoints
 * ([start,end) in the viewer zone). The default seven days are exact; wider
 * recent presets can reach back to seven active days for quiet bots.
 */

import type { TimelineDay } from "@/lib/timelineTypes";
import { addDays, daysBetween, formatShortDay } from "./timelineDates";

export type TimelineRange =
  | { kind: "recent"; days: number }
  | { kind: "all" }
  | { kind: "custom"; from: string; to: string; fromTime?: string; toTime?: string };

export function rangeClocks(range: TimelineRange): { fromTime?: string; toTime?: string } {
  if (range.kind !== "custom") return {};
  return range.from <= range.to ? { fromTime: range.fromTime, toTime: range.toTime }
    : { fromTime: range.toTime, toTime: range.fromTime };
}

export const DEFAULT_TIMELINE_RANGE: TimelineRange = { kind: "recent", days: 7 };
export const RECENT_PRESETS = [7, 30, 90] as const;
/** A "recent" range still shows at least this many active days. */
const RECENT_MIN_ACTIVE_DAYS = 7;

/** Which days the rail covers: [since, until] inclusive, floored to the last `minDays` active days. */
export interface TimelineWindow {
  since: string | null;
  until: string | null;
  minDays: number;
}

const DAY_MS = 86_400_000;

export function resolveRange(range: TimelineRange, today: string): TimelineWindow {
  switch (range.kind) {
    case "recent":
      return { since: addDays(today, -(range.days - 1)), until: null,
        minDays: range.days <= 7 ? 0 : RECENT_MIN_ACTIVE_DAYS };
    case "all":
      return { since: null, until: null, minDays: 0 };
    case "custom": {
      const [from, to] = range.from <= range.to ? [range.from, range.to] : [range.to, range.from];
      return { since: from, until: to, minDays: 0 };
    }
  }
}

/** Sorted days inside `window` (all days when no window is given). */
export function windowDays(days: readonly TimelineDay[], window?: TimelineWindow): TimelineDay[] {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  if (!window) return sorted;
  const { since, until, minDays } = window;
  const inRange = sorted.filter((d) => (!since || d.date >= since) && (!until || d.date <= until));
  if (until || inRange.length >= minDays) return inRange;
  return sorted.slice(Math.max(0, sorted.length - minDays));
}

/** Compact chip text: "30d", "All", "Sep 1 – 15", "Aug 28 – Sep 3". */
export function rangeLabel(range: TimelineRange, currentYear: number): string {
  if (range.kind === "recent") return `${range.days}d`;
  if (range.kind === "all") return "All";
  const [from, to] = range.from <= range.to ? [range.from, range.to] : [range.to, range.from];
  const fromText = formatShortDay(from, currentYear);
  const clocks = rangeClocks(range);
  const clockLabel = clocks.fromTime || clocks.toTime ? ` · ${clocks.fromTime ?? "00:00"}–${clocks.toTime ?? "end"}` : "";
  if (from === to) return fromText + clockLabel;
  const toText = formatShortDay(to, currentYear);
  const sameMonth = from.slice(0, 7) === to.slice(0, 7) && from.slice(0, 4) === String(currentYear);
  return `${fromText} – ${sameMonth ? toText.replace(/^\w+ /, "") : toText}${clockLabel}`;
}

/** 6×7 Sunday-first month grid of YYYY-MM-DD keys (leading/trailing days from adjacent months). */
export function monthGrid(year: number, month: number): string[] {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const start = first.getTime() - first.getUTCDay() * DAY_MS;
  return Array.from({ length: 42 }, (_, i) => new Date(start + i * DAY_MS).toISOString().slice(0, 10));
}

/** Activity level 0–4 on a log scale relative to the busiest day, for heat shading. */
export function heatLevel(count: number, max: number): number {
  if (count <= 0 || max <= 0) return 0;
  return Math.max(1, Math.min(4, Math.ceil((4 * Math.log1p(count)) / Math.log1p(max))));
}

export interface RangeSummary {
  activeDays: number;
  spanDays: number;
  messages: number;
  prompts: number;
  threads: number;
}

export function summarizeDays(days: readonly TimelineDay[]): RangeSummary {
  const threads = new Set<string>();
  let messages = 0;
  let prompts = 0;
  for (const d of days) {
    messages += d.message_count;
    prompts += d.user_prompt_count;
    d.session_ids.forEach((id) => threads.add(id));
  }
  const dates = days.map((d) => d.date).sort();
  const spanDays = dates.length ? daysBetween(dates[0], dates[dates.length - 1]) + 1 : 0;
  return { activeDays: days.length, spanDays, messages, prompts, threads: threads.size };
}

/** Validates a persisted value (localStorage is untrusted across versions). */
export function isTimelineRange(value: unknown): value is TimelineRange {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.kind === "all") return true;
  if (v.kind === "recent") return typeof v.days === "number" && Number.isInteger(v.days) && v.days >= 1 && v.days <= 90;
  const day = (value: unknown): value is string => {
    if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  const clock = (value: unknown) => value === undefined || typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  return v.kind === "custom" && day(v.from) && day(v.to) && Math.abs(daysBetween(v.from, v.to)) < 90
    && clock(v.fromTime) && clock(v.toTime);
}
