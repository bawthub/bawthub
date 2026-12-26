/**
 * TASK-4086: the person's own reminders and topic reports, as llm-bawt's
 * GET /v1/prompt-schedules/coming-up and its `coming_up_changed` events show
 * them, and the words the homepage uses for them.
 */
import { clockAt, clockLabel, dayNumber } from "./topicReports";

/** Rows shown before "Show more". */
export const COMING_UP_SHOWN = 4;

interface Base { id: string; title: string; bot_id: string | null; /** When it's next due; when it was due, for a missed one. */ at: string }
export interface ReminderItem extends Base {
  kind: "once" | "repeat";
  schedule_id: string;
  cron: string | null;
  interval_seconds: number | null;
}
export interface MissedItem extends Base { kind: "missed"; schedule_id: string; run_id: string; reason: "failed" | "late" | "unknown" }
export interface ReportComingUp extends Base { kind: "report"; cadence: "daily" | "weekly"; local_time: string; timezone: string }
export type ComingUpItem = ReminderItem | MissedItem | ReportComingUp;

export interface ComingUp {
  at: number;
  items: ComingUpItem[];
  /** The person has had a reminder before, so examples are no use to them. */
  reminded: boolean;
}

/** One frame carries one person's whole list. */
export function parseComingUpChanged(detail: unknown): (ComingUp & { user_id: string }) | null {
  const raw = detail as { _type?: unknown; user_id?: unknown; at?: unknown; items?: unknown; reminded?: unknown } | null;
  if (!raw || raw._type !== "coming_up_changed" || typeof raw.user_id !== "string"
    || typeof raw.at !== "number" || !Array.isArray(raw.items)) return null;
  return { user_id: raw.user_id, at: raw.at, items: raw.items as ComingUpItem[], reminded: raw.reminded === true };
}

/** What didn't go off first, then by next time: the server's order. */
export function sortComingUp(items: ComingUpItem[]): ComingUpItem[] {
  return [...items].sort((a, b) => Number(b.kind === "missed") - Number(a.kind === "missed")
    || Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
}

const weekday = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(new Date(iso));

/** "today at 6:00 PM", "tomorrow at 7:17 AM", "Mon, Dec 28 at 9:00 AM"; the year when it isn't this one. */
export function dayAndTime(iso: string, timeZone: string, now: number): string {
  const date = new Date(iso);
  const days = dayNumber(date, timeZone) - dayNumber(new Date(now), timeZone);
  const near = ({ [-1]: "yesterday", 0: "today", 1: "tomorrow" } as Record<number, string>)[days];
  const year = (at: Date) => new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(at);
  const day = near ?? new Intl.DateTimeFormat("en-US", {
    timeZone, weekday: "short", month: "short", day: "numeric",
    ...(year(date) === year(new Date(now)) ? {} : { year: "numeric" }),
  }).format(date);
  return `${day} at ${clockAt(iso, timeZone)}`;
}

const DAY = 86_400;

/** "Every Sunday", "Every weekday", "Every 2 hours"; null for a pattern with no short name. */
function repeats(item: ReminderItem, timeZone: string): { every: string; daily: boolean } | null {
  const seconds = item.interval_seconds;
  if (seconds) {
    if (seconds === DAY) return { every: "Every day", daily: true };
    if (seconds === 7 * DAY) return { every: `Every ${weekday(item.at, timeZone)}`, daily: true };
    for (const [size, unit] of [[DAY, "day"], [3600, "hour"], [60, "minute"]] as const) {
      if (seconds % size === 0) return { every: seconds === size ? `Every ${unit}` : `Every ${seconds / size} ${unit}s`, daily: false };
    }
    return null;
  }
  // One time of day, on every day of every month.
  const days = /^\d+\s+\d+\s+\*\s+\*\s+(\S+)$/.exec(item.cron?.trim() ?? "")?.[1]?.toUpperCase();
  if (!days) return null;
  // The day comes from the next run, which may fall on another day here than where it was set.
  const next = weekday(item.at, timeZone);
  if (days === "*") return { every: "Every day", daily: true };
  if (/^([0-7]|[A-Z]{3})$/.test(days)) return { every: `Every ${next}`, daily: true };
  if (/^(1-5|MON-FRI)$/.test(days) && !next.startsWith("S")) return { every: "Every weekday", daily: true };
  return null;
}

const REASONS: Record<MissedItem["reason"], string> = {
  failed: "Didn’t go off WHEN. The bot couldn’t finish it.",
  late: "Didn’t go off WHEN. It couldn’t start in time.",
  unknown: "May not have gone off WHEN.",
};

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The line under a title: when it goes off, or that it didn't and why. */
export function comingUpWhen(item: ComingUpItem, timeZone: string, now: number): string {
  const next = dayAndTime(item.at, timeZone, now);
  if (item.kind === "missed") return REASONS[item.reason].replace("WHEN", next);
  if (item.kind === "report") {
    // The set time, not `at`: a retry runs at an odd time once.
    const clock = item.timezone === timeZone ? clockLabel(item.local_time) : clockAt(item.at, timeZone);
    return `Every ${item.cadence === "weekly" ? weekday(item.at, timeZone) : "day"} at ${clock}`;
  }
  if (item.kind === "once") return capital(next);
  const pattern = repeats(item, timeZone);
  if (!pattern) return `Repeats, next ${next}`;
  return pattern.daily ? `${pattern.every} at ${clockAt(item.at, timeZone)}` : `${pattern.every}, next ${next}`;
}

/** First things to try, offered on a new install until the first reminder. */
export const COMING_UP_EXAMPLES = [
  "Remind me Friday at 9 AM to call the dentist",
  "Every Sunday at 6 PM, help me plan the week",
  "Each evening, tell me if I’ll need an umbrella tomorrow",
] as const;
