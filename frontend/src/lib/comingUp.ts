/**
 * TASK-4086: the person's own reminders and topic reports, as llm-bawt's
 * GET /v1/prompt-schedules/coming-up and its `coming_up_changed` events show
 * them, and the words the homepage uses for them.
 */
import { clockAt, clockLabel, dayNumber, type ReportStatus } from "./topicReports";
import { viewerTimeZone, zonedLocal } from "./viewerTimeZone";

/** Rows shown before "Show more". */
export const COMING_UP_SHOWN = 4;

interface Base { id: string; title: string; bot_id: string | null; /** When it's next due; when it was due, for a missed one. */ at: string }
export interface ReminderItem extends Base {
  kind: "once" | "repeat";
  schedule_id: string;
  cron: string | null;
  interval_seconds: number | null;
  /** The bot calls their phone instead of sending a message (TASK-4242). */
  ring?: boolean;
}
export interface MissedItem extends Base { kind: "missed"; schedule_id: string; run_id: string; reason: "failed" | "late" | "unknown" }
export interface ReportComingUp extends Base { kind: "report"; cadence: "daily" | "weekly"; local_time: string; timezone: string }
/** A finished report nobody has opened yet; `at` is when it was finished. */
export interface NewReportItem extends Base { kind: "new_report"; report_id: string; status: ReportStatus }
export type ComingUpItem = ReminderItem | MissedItem | ReportComingUp | NewReportItem;

export interface ComingUp {
  at: number;
  items: ComingUpItem[];
  /** The person has had a reminder before, so examples are no use to them. */
  reminded: boolean;
}

export const comingUpKey = (user: string) => ["home", "coming-up", user] as const;

/** One frame carries one person's whole list. */
export function parseComingUpChanged(detail: unknown): (ComingUp & { user_id: string }) | null {
  const raw = detail as { _type?: unknown; user_id?: unknown; at?: unknown; items?: unknown; reminded?: unknown } | null;
  if (!raw || raw._type !== "coming_up_changed" || typeof raw.user_id !== "string"
    || typeof raw.at !== "number" || !Array.isArray(raw.items)) return null;
  return { user_id: raw.user_id, at: raw.at, items: raw.items as ComingUpItem[], reminded: raw.reminded === true };
}

const FIRST: Partial<Record<ComingUpItem["kind"], number>> = { missed: 0, new_report: 1 };

/** What didn't go off first, then new reports (newest first), then by next time: the server's order. */
export function sortComingUp(items: ComingUpItem[]): ComingUpItem[] {
  return [...items].sort((a, b) => (FIRST[a.kind] ?? 2) - (FIRST[b.kind] ?? 2)
    || (Date.parse(a.at) - Date.parse(b.at)) * (a.kind === "new_report" ? -1 : 1) || a.id.localeCompare(b.id));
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

/**
 * "Tomorrow at 10:00 AM" on `zone`'s clock (this browser's by default), as of
 * now; undefined for something that isn't a time. A time with no offset is
 * already on that clock.
 */
export function dayAndTimeHere(at: string, zone = viewerTimeZone()): string | undefined {
  try {
    if (!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(at)) return capital(dayAndTime(at, zone, Date.now()));
    // Worked out in UTC, which has no clock changes: read as an instant, 2:30 AM can move an hour.
    const today = Date.parse(`${zonedLocal(new Date().toISOString(), zone)}Z`);
    return capital(dayAndTime(`${at.replace(" ", "T")}Z`, "UTC", today));
  } catch {
    return undefined; // not a time, or not a time zone
  }
}

const DAY = 86_400;

/** "Every day", "Every 2 hours", "Every 90 seconds". */
export function everyInterval(seconds: number): string {
  const [size, unit] = ([[DAY, "day"], [3600, "hour"], [60, "minute"], [1, "second"]] as const).find(([size]) => seconds % size === 0)!;
  return seconds === size ? `Every ${unit}` : `Every ${seconds / size} ${unit}s`;
}

/** Monday first, the order they are read out in. */
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** A cron day of the week as 1 (Monday) to 7 (Sunday; cron also writes it 0); null if it isn't one. */
function cronDay(text: string): number | null {
  if (/^[0-7]$/.test(text)) return Number(text) || 7;
  return WEEKDAYS.findIndex((name) => name.slice(0, 3).toUpperCase() === text) + 1 || null;
}

/** The days a cron's last field names ("*", "1,3", "MON-FRI", "0,2-4"), Monday first; null for anything else. */
function cronDays(field: string): string[] | null {
  if (field === "*") return WEEKDAYS;
  const on = new Set<number>();
  for (const part of field.toUpperCase().split(",")) {
    const [from, to, ...extra] = part.split("-");
    const first = cronDay(from);
    const last = to === undefined ? first : cronDay(to);
    if (!first || !last || extra.length) return null;
    if (to !== undefined && first === last) {
      // The scheduler goes all the way round: "1-1" is every day, not Monday.
      for (let day = 1; day <= 7; day++) on.add(day);
      continue;
    }
    // A range that starts on Sunday ("0-2") runs on into Monday.
    const start = to !== undefined && first === 7 && from !== "7" ? 0 : first;
    if (start > last) return null;
    for (let day = start; day <= last; day++) on.add(day || 7);
  }
  return WEEKDAYS.filter((_, index) => on.has(index + 1));
}

/**
 * A cron that goes off at one time of day on some days of the week, as written
 * in its own time zone; null for any other pattern.
 */
function simpleCron(cron: string | null | undefined): { days: string[]; time: string } | null {
  const [, minute, hour, on] = /^(\d+)\s+(\d+)\s+\*\s+\*\s+(\S+)$/.exec(cron?.trim() ?? "") ?? [];
  const days = on ? cronDays(on) : null;
  return days && { days, time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}` };
}

/** "Every day", "Every weekday", "Every Monday", "Mondays, Wednesdays and Fridays". */
function daysText(days: string[]): string {
  if (days.length === 7) return "Every day";
  if (days.length === 1) return `Every ${days[0]}`;
  if (days.join() === WEEKDAYS.slice(0, 5).join()) return "Every weekday";
  return `${days.slice(0, -1).map((day) => `${day}s`).join(", ")} and ${days.at(-1)}s`;
}

/** "Mondays and Wednesdays at 9:00 AM", in the cron's own time zone; null for a pattern with no short name. */
export function cronText(cron: string | null | undefined): string | null {
  const simple = simpleCron(cron);
  return simple && `${daysText(simple.days)} at ${clockLabel(simple.time)}`;
}

/** "Every Sunday", "Every weekday", "Every 2 hours"; null for a pattern with no short name. */
function repeats(item: ReminderItem, timeZone: string): { every: string; daily: boolean } | null {
  const seconds = item.interval_seconds;
  if (seconds) {
    if (seconds === 7 * DAY) return { every: `Every ${weekday(item.at, timeZone)}`, daily: true };
    return seconds % 60 ? null : { every: everyInterval(seconds), daily: seconds === DAY };
  }
  const simple = simpleCron(item.cron);
  if (!simple) return null;
  const every = daysText(simple.days);
  // The next run may fall on another day here than where it was set.
  const next = weekday(item.at, timeZone);
  if (simple.days.length === 1) return { every: `Every ${next}`, daily: true };
  if (simple.days.length === 7) return { every, daily: true };
  if (every === "Every weekday") return next.startsWith("S") ? null : { every, daily: true };
  // Several days hold here only if the clock reads the same here as there.
  const same = simple.days.includes(next) && clockAt(item.at, timeZone) === clockLabel(simple.time);
  return same ? { every, daily: true } : null;
}

const REASONS: Record<MissedItem["reason"], string> = {
  failed: "Didn’t go off WHEN. The bot couldn’t finish it.",
  late: "Didn’t go off WHEN. It couldn’t start in time.",
  unknown: "May not have gone off WHEN.",
};

/** What a report nobody has opened came to. */
const NEW_REPORT: Partial<Record<ReportStatus, string>> = {
  nothing_new: "Nothing new",
  no_sources: "Couldn’t get the news",
  failed: "Couldn’t be finished",
};

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The line under a title: when it goes off, or that it didn't and why. */
export function comingUpWhen(item: ComingUpItem, timeZone: string, now: number): string {
  const next = dayAndTime(item.at, timeZone, now);
  if (item.kind === "missed") return REASONS[item.reason].replace("WHEN", next);
  if (item.kind === "new_report") return `${NEW_REPORT[item.status] ?? "New report"} · ${capital(next)}`;
  if (item.kind === "report") {
    // The set time, not `at`: a retry runs at an odd time once.
    const clock = item.timezone === timeZone ? clockLabel(item.local_time) : clockAt(item.at, timeZone);
    return `Every ${item.cadence === "weekly" ? weekday(item.at, timeZone) : "day"} at ${clock}`;
  }
  if (item.kind === "once") return item.ring ? `Phone call ${next}` : capital(next);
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
