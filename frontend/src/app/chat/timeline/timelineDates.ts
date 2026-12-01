/**
 * Calendar-day helpers for the Chat Timeline (TASK-971), pure.
 *
 * Days are YYYY-MM-DD keys in the viewer's zone (the server buckets by the
 * same zone). All arithmetic is on UTC-midnight of the key, so DST never
 * shifts a day.
 */

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86_400_000;

export function parseDateKey(date: string): { y: number; m: number; d: number; utc: number; weekday: number } {
  const [y, m, d] = date.split("-").map(Number);
  const utc = Date.UTC(y, m - 1, d);
  return { y, m, d, utc, weekday: new Date(utc).getUTCDay() };
}

/** Whole calendar days between two YYYY-MM-DD keys (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((parseDateKey(b).utc - parseDateKey(a).utc) / DAY_MS);
}

/** YYYY-MM-DD shifted by `n` calendar days. */
export function addDays(date: string, n: number): string {
  return new Date(parseDateKey(date).utc + n * DAY_MS).toISOString().slice(0, 10);
}

/** "Tue, Sep 29" — with the year appended when it isn't `currentYear`. */
export function formatDayLabel(date: string, currentYear: number): string {
  const { y, m, d, weekday } = parseDateKey(date);
  const base = `${WEEKDAYS[weekday]}, ${MONTHS[m - 1]} ${d}`;
  return y === currentYear ? base : `${base}, ${y}`;
}

/** "Sep 29" (year appended when it isn't `currentYear`). */
export function formatShortDay(date: string, currentYear: number): string {
  return formatDayLabel(date, currentYear).replace(/^\w+, /, "");
}

const dateKeyFormatters = new Map<string, Intl.DateTimeFormat>();

/** YYYY-MM-DD of an epoch-seconds timestamp in `tz` (matches the server buckets). */
export function localDateKey(tsSeconds: number, tz: string): string {
  let fmt = dateKeyFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    dateKeyFormatters.set(tz, fmt);
  }
  return fmt.format(new Date(tsSeconds * 1000));
}

/**
 * Relative section a day belongs to, seen from `today`: "Today",
 * "Yesterday", "This week" (same Sunday-start week), "Last week", then the
 * month ("Sep", or "Sep 2025" outside the current year).
 */
export function relativeSection(date: string, today: string): string {
  const ago = daysBetween(date, today);
  if (ago <= 0) return "Today";
  if (ago === 1) return "Yesterday";
  const startOfWeek = addDays(today, -parseDateKey(today).weekday);
  if (date >= startOfWeek) return "This week";
  if (date >= addDays(startOfWeek, -7)) return "Last week";
  const { y, m } = parseDateKey(date);
  return y === parseDateKey(today).y ? MONTHS[m - 1] : `${MONTHS[m - 1]} ${y}`;
}

/** Day name relative to `today`: "Today", "Yesterday", else "Tue, Sep 29". */
export function relativeDayLabel(date: string, today: string): string {
  const ago = daysBetween(date, today);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return formatDayLabel(date, parseDateKey(today).y);
}

const clockFormatters = new Map<string, Intl.DateTimeFormat>();

/** "9:14 PM" for an epoch-seconds timestamp in `tz`. */
export function formatClock(tsSeconds: number, tz: string): string {
  let fmt = clockFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
    clockFormatters.set(tz, fmt);
  }
  return fmt.format(new Date(tsSeconds * 1000));
}
