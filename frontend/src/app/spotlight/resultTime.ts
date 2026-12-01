/**
 * Spotlight result timestamps: "Oct 24 · 12:19 PM · 8m ago" (year added when
 * it isn't the current year). Pure — callers pass `now` (see useMinuteNow) so
 * the relative part ticks from one shared timer and tests stay deterministic.
 */

/** Result timestamps arrive as epoch seconds (messages), epoch ms, or ISO strings. */
export function toResultDate(value: number | string | null | undefined): Date | null {
  if (value == null || value === "") return null;
  // Epoch seconds stay below 1e11 until the year 5138; anything larger is ms.
  const date = new Date(typeof value === "number" ? (Math.abs(value) < 1e11 ? value * 1000 : value) : value);
  return Number.isFinite(date.getTime()) ? date : null;
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86_400], ["month", 30 * 86_400], ["week", 7 * 86_400], ["day", 86_400], ["hour", 3_600], ["minute", 60],
];

export function relativeLabel(date: Date, now: number, locale?: string): string {
  const seconds = Math.round((date.getTime() - now) / 1000);
  // numeric "always" keeps the compact "1d ago" / "1y ago" shape instead of "yesterday" / "last yr.".
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return new Intl.RelativeTimeFormat(locale, { style: "narrow" }).format(Math.trunc(seconds / size), unit);
  }
  return new Intl.RelativeTimeFormat(locale, { style: "narrow", numeric: "auto" }).format(0, "second");
}

export interface ResultTime {
  /** Machine-readable value for `<time dateTime>`. */
  iso: string;
  /** Visible label: date · time · relative. */
  label: string;
  /** Hover title: full local date/time plus the ISO value. */
  title: string;
}

export function formatResultTime(value: number | string | null | undefined, now: number, locale?: string): ResultTime | null {
  const date = toResultDate(value);
  if (!date) return null;
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const day = date.toLocaleDateString(locale, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
  const time = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const iso = date.toISOString();
  return {
    iso,
    label: `${day} · ${time} · ${relativeLabel(date, now, locale)}`,
    title: `${date.toLocaleString(locale, { dateStyle: "full", timeStyle: "long" })} (${iso})`,
  };
}
