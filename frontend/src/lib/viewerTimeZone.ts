/** The IANA time zone of this browser, so of the person using it. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** "2026-12-29", `days` later. */
export const shiftDay = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const dayFormat = (timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });

/** The calendar day an instant falls on in `timeZone`, "YYYY-MM-DD". */
export const localDay = (at: number | Date, timeZone = viewerTimeZone()): string => dayFormat(timeZone).format(at);

/** When `day` starts in `timeZone`: its first minute, which is 1 AM where the clocks skip midnight. */
export function dayStart(day: string, timeZone: string): number {
  const format = dayFormat(timeZone);
  const minute = 60_000;
  // Every zone's midnight is within 15 hours of UTC's, and its days only go forward.
  const utc = Date.parse(`${day}T00:00:00Z`);
  let before = utc / minute - 15 * 60;
  let from = utc / minute + 15 * 60;
  while (from - before > 1) {
    const middle = Math.floor((before + from) / 2);
    if (format.format(middle * minute) >= day) from = middle; else before = middle;
  }
  return from * minute;
}

/** An instant as a wall-clock "YYYY-MM-DDTHH:MM" in `timezone`, for a datetime-local field. */
export function zonedLocal(instant: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(instant));
  const part = (key: string) => parts.find((p) => p.type === key)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}
