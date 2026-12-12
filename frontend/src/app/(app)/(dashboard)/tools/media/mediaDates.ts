/** Date filter for the media library: quick picks, months and a custom range.
 *  Ranges use local days; `since` is inclusive and `until` exclusive. */

export type DateRange = { since?: string; until?: string };

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH = /^m:(\d{4})-(\d{2})$/;

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** A `YYYY-MM-DD` input value as local midnight, or null when empty/invalid. */
export function parseDay(value: string): Date | null {
  const match = DAY.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  // Reject roll-overs such as Feb 30 or month 13.
  return date.getMonth() !== Number(match[2]) - 1 || date.getDate() !== Number(match[3]) ? null : date;
}

/** Choice options: quick picks, the last 12 months, then a custom range. */
export function dateOptions(now: Date): { value: string; label: string }[] {
  const months = Array.from({ length: 12 }, (_, index) => {
    const month = new Date(now.getFullYear(), now.getMonth() - index, 1);
    const key = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}`;
    return { value: `m:${key}`, label: month.toLocaleDateString(undefined, { month: "long", year: "numeric" }) };
  });
  return [
    { value: "all", label: "Any date" },
    { value: "7d", label: "Last 7 days" },
    { value: "30d", label: "Last 30 days" },
    ...months,
    { value: "custom", label: "Custom range…" },
  ];
}

/** The API range for a choice. `from`/`to` are the custom inputs; `to` is inclusive. */
export function dateRange(choice: string, from: string, to: string, now: Date): DateRange {
  if (choice === "7d" || choice === "30d") {
    return { since: addDays(startOfDay(now), choice === "7d" ? -6 : -29).toISOString() };
  }
  const month = MONTH.exec(choice);
  if (month) {
    const start = new Date(Number(month[1]), Number(month[2]) - 1, 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    return { since: start.toISOString(), until: end.toISOString() };
  }
  if (choice !== "custom") return {};
  let start = parseDay(from);
  let last = parseDay(to);
  if (start && last && start > last) [start, last] = [last, start];
  return {
    ...(start ? { since: start.toISOString() } : {}),
    ...(last ? { until: addDays(last, 1).toISOString() } : {}),
  };
}
