import { daysBetween, formatClock, localDateKey } from "../timeline/timelineDates";
import type { ContinuitySource } from "./sessionDetailsApi";

function sourceDate(timestamp: number | undefined): Date | null {
  if (timestamp == null || !Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp * 1000);
  return Number.isNaN(date.getTime()) ? null : date;
}

export interface ContinuityDay {
  key: string;
  timestamp?: number;
  messages: ContinuitySource[];
}

/** Consecutive local days only: keep original selection order and unknown dates intact. */
export function groupContinuityDays(messages: ContinuitySource[], timeZone: string): ContinuityDay[] {
  const days: ContinuityDay[] = [];
  for (const message of messages) {
    const key = sourceDate(message.timestamp) ? localDateKey(message.timestamp!, timeZone) : "unknown";
    const previous = days.at(-1);
    if (previous?.key === key) previous.messages.push(message);
    else days.push({ key, timestamp: message.timestamp, messages: [message] });
  }
  return days;
}

export function continuityDayLabel(timestamp: number | undefined, now: number, timeZone: string) {
  const date = sourceDate(timestamp);
  if (!date) return { relative: "Date not recorded", exact: "" };
  const ago = daysBetween(localDateKey(timestamp!, timeZone), localDateKey(now / 1000, timeZone));
  return {
    relative: ago === 0 ? "Today" : ago === 1 ? "Yesterday" : new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(-ago, "day"),
    exact: date.toLocaleDateString(undefined, { timeZone, weekday: "long", month: "short", day: "numeric", year: "numeric" }),
  };
}

export function continuityTimeLabel(timestamp: number | undefined, now: number, timeZone: string) {
  const date = sourceDate(timestamp);
  if (!date) return null;
  const seconds = (date.getTime() - now) / 1000;
  const magnitude = Math.abs(seconds);
  const unit = magnitude < 3600 ? "minute" : magnitude < 86400 ? "hour" : "day";
  const divisor = unit === "minute" ? 60 : unit === "hour" ? 3600 : 86400;
  return {
    iso: date.toISOString(),
    clock: formatClock(timestamp!, timeZone),
    relative: magnitude < 60 ? "just now" : new Intl.RelativeTimeFormat("en", { numeric: "always" }).format(Math.trunc(seconds / divisor), unit),
    exact: date.toLocaleString(undefined, { timeZone, weekday: "long", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }),
  };
}
