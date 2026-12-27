import { cronText, everyInterval } from "@/lib/comingUp";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import { scheduleRequest, type PromptSchedule, type ScheduleTiming, type TimingKind } from "./api";

export interface TimingDraft {
  kind: TimingKind;
  timezone: string;
  local: string;
  interval: string;
  unit: "minutes" | "hours" | "days";
  cron: string;
  starts: string;
  ends: string;
  offsets: Record<string, string>;
}
export function zonedLocal(instant: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(instant));
  const part = (key: string) => parts.find((p) => p.type === key)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}
export function initialTiming(schedule?: PromptSchedule): TimingDraft {
  const t = schedule?.timing;
  const timezone = t?.timezone ?? viewerTimeZone();
  const seconds = t?.interval_seconds ?? 3600;
  const unit = seconds % 86400 === 0 ? "days" : seconds % 3600 === 0 ? "hours" : "minutes";
  return {
    kind: t?.kind ?? "once", timezone,
    local: zonedLocal(t?.once_at || t?.anchor_at || new Date(Date.now() + 3600000).toISOString(), timezone),
    interval: String(seconds / { minutes: 60, hours: 3600, days: 86400 }[unit]), unit,
    cron: t?.cron_expression ?? "0 9 * * *",
    starts: t?.starts_at ? zonedLocal(t.starts_at, timezone) : "",
    ends: t?.ends_at ? zonedLocal(t.ends_at, timezone) : "",
    offsets: Object.fromEntries(([['local', t?.once_at || t?.anchor_at], ['starts', t?.starts_at], ['ends', t?.ends_at]] as const)
      .filter((entry): entry is ["local" | "starts" | "ends", string] => !!entry[1])
      .map(([field, instant]) => [field, String(offsetAt(instant, timezone))])),
  };
}
function offsetAt(instant: string, timezone: string): number {
  // This UTC construction computes an offset only; execution instants always come from resolve-local.
  return Math.round((Date.parse(`${zonedLocal(instant, timezone)}:00Z`) - Math.floor(Date.parse(instant) / 60000) * 60000) / 60000);
}
export class LocalTimeError extends Error {
  constructor(public field: string, public cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}
export function localOffsetChoices(error: LocalTimeError | undefined): number[] {
  const cause = error?.cause;
  const detail = cause && typeof cause === "object" && "detail" in cause ? cause.detail : null;
  if (!detail || typeof detail !== "object") return [];
  const record = detail as Record<string, unknown>;
  const choices = record.offset_choices ?? record.offsets ?? record.choices ?? record.offset_minutes;
  if (!Array.isArray(choices)) return [];
  return choices.flatMap((choice: unknown) => {
    const offset = typeof choice === "number" ? choice : choice && typeof choice === "object" && "offset_minutes" in choice ? choice.offset_minutes : null;
    return typeof offset === "number" && Number.isFinite(offset) ? [offset] : [];
  });
}
export async function resolveTiming(draft: TimingDraft, user: string, signal: AbortSignal): Promise<ScheduleTiming> {
  const resolve = async (field: "local" | "starts" | "ends") => {
    try {
      const value = draft[field];
      if (!value) throw new Error("Choose a date and time.");
      const offset = draft.offsets[field];
      const result = await scheduleRequest<{ utc: string }>(user, "/resolve-local", { method: "POST", signal, body: JSON.stringify({ local: value, timezone: draft.timezone, ...(offset !== undefined && offset !== "" ? { offset_minutes: Number(offset) } : {}) }) });
      return result.utc;
    } catch (error) { throw new LocalTimeError(field, error); }
  };
  const timing: ScheduleTiming = { kind: draft.kind, timezone: draft.timezone };
  if (draft.kind === "once") timing.once_at = await resolve("local");
  if (draft.kind === "interval") {
    const count = Number(draft.interval);
    if (!Number.isSafeInteger(count) || count < 1) throw new Error("Interval must be a positive whole number.");
    timing.interval_seconds = count * { minutes: 60, hours: 3600, days: 86400 }[draft.unit];
    timing.anchor_at = await resolve("local");
  }
  if (draft.kind === "cron") {
    timing.cron_expression = draft.cron.trim();
    if (draft.starts) timing.starts_at = await resolve("starts");
  }
  if (draft.kind !== "once" && draft.ends) timing.ends_at = await resolve("ends");
  return timing;
}
/** How often it runs, in the schedule's own time zone; a pattern with no short name shows its cron. */
export function timingSummary(timing: ScheduleTiming): string {
  if (timing.kind === "once") return "One time";
  if (timing.kind === "interval") return timing.interval_seconds ? everyInterval(timing.interval_seconds) : "Repeats";
  return cronText(timing.cron_expression) ?? (timing.cron_expression || "Calendar schedule");
}
export function exactTime(value: string | null | undefined, timezone?: string): string {
  if (!value) return "—";
  try { return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "long", timeZone: timezone }).format(new Date(value)); }
  catch { return value; }
}
export function relativeTime(value: string): string {
  const seconds = (Date.parse(value) - Date.now()) / 1000;
  const unit = Math.abs(seconds) >= 86400 ? "day" : Math.abs(seconds) >= 3600 ? "hour" : "minute";
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(Math.round(seconds / { minute: 60, hour: 3600, day: 86400 }[unit]), unit);
}
