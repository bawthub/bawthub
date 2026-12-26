const ISO_WITHOUT_TIMEZONE_RE = /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/;

/**
 * Epoch time in the asked-for unit from a Date, epoch seconds or milliseconds
 * (number or numeric text), or a date string. A time without a zone is UTC.
 * Numbers above 1e10 are milliseconds (as seconds that is the year 2286). A
 * number already in the asked-for unit comes back untouched: chat paging
 * compares cursors exactly.
 */
function toEpoch(value: unknown, unit: "ms" | "s"): number | null {
  const fromMs = (ms: number) => Number.isNaN(ms) ? null : unit === "ms" ? ms : ms / 1000;
  const fromNumber = (n: number) => n > 10_000_000_000 ? fromMs(n) : unit === "ms" ? n * 1000 : n;
  // The Better Auth client parses ISO date fields into Date objects.
  if (value instanceof Date) return fromMs(value.getTime());
  if (typeof value === "number") return Number.isFinite(value) ? fromNumber(value) : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  const numeric = Number(text);
  if (Number.isFinite(numeric)) return fromNumber(numeric);
  return fromMs(Date.parse(ISO_WITHOUT_TIMEZONE_RE.test(text) ? `${text.replace(" ", "T")}Z` : text));
}

export const toEpochMs = (value: unknown): number | null => toEpoch(value, "ms");
export const toEpochSeconds = (value: unknown): number | null => toEpoch(value, "s");

/**
 * "just now" / "5m ago" / "3h ago" / "2d ago". Shared by task rows, the task
 * detail view and Playground; returns "" for an unparseable date. `short` is
 * for narrow table columns: "5m", "2d", then "3mo" from 30 days.
 * `dateAfterWeek` gives the date ("Aug 4") from 7 days.
 */
export function timeAgo(value: unknown, now = Date.now(), { short = false, dateAfterWeek = false } = {}): string {
  const at = toEpochMs(value);
  if (at === null) return "";
  const ago = short ? "" : " ago";
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m${ago}`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h${ago}`;
  const days = Math.floor(hr / 24);
  if (dateAfterWeek && days >= 7) return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (short && days >= 30) return `${Math.floor(days / 30)}mo`;
  return `${days}d${ago}`;
}

export function formatRelativeTime(value: unknown, now = Date.now()): string {
  const epoch = toEpochMs(value);
  if (epoch === null) return "Never";

  const deltaMs = Math.max(0, now - epoch);
  const seconds = Math.floor(deltaMs / 1000);

  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;

  const weeks = Math.floor(days / 7);
  return `${weeks}w ago`;
}

export function formatShortTimestamp(value: unknown): string {
  const epoch = toEpochMs(value);
  if (epoch === null) return "-";

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(epoch));
}

/** Local clock time, with the day once it isn't today: "4:33 AM", "Thu 11:10 PM", then "Dec 12 11:10 PM" from 6 days. */
export function formatDayTime(value: unknown, now = Date.now()): string {
  const epoch = toEpochMs(value);
  if (epoch === null) return "";
  const date = new Date(epoch);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  const recent = Math.abs(now - epoch) < 6 * 86_400_000;
  return `${date.toLocaleDateString(undefined, recent ? { weekday: "short" } : { month: "short", day: "numeric" })} ${time}`;
}

export function formatFullTimestamp(value: unknown): string {
  const epoch = toEpochMs(value);
  if (epoch === null) return "-";

  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(epoch));
}

/**
 * Compact duration: "3d 4h", "3d", "5h 12m", "8m", "42s". The two largest
 * non-zero units only. `wholeMinutes` reports anything under a minute as
 * "<1m" for views that tick per minute (TASK-2228: one formatter for uptimes
 * and countdowns instead of per-page copies).
 */
export function formatDuration(seconds: number, { wholeMinutes = false } = {}): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const s = Math.floor(seconds);
  if (s < 60) return wholeMinutes ? "<1m" : `${s}s`;
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

/** A length of time as one plain unit, for sentences: "45 seconds", "20 minutes", "34 hours", "3 days".
 * A unit starts at two of it ("90 minutes", "24 hours"), so rounding never hides much. */
export function formatDurationWords(seconds: number): string {
  const [size, unit] = ([[86_400, "day"], [3600, "hour"], [60, "minute"]] as const)
    .find(([size]) => seconds >= 2 * size) ?? [1, "second"];
  const count = Math.round(seconds / size);
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** An age that has passed `limit`, in words; "just over 15 minutes" when both round to the same. */
export function formatOverdueWords(age: number, limit: number): string {
  const words = formatDurationWords(age);
  return words === formatDurationWords(limit) ? `just over ${words}` : words;
}
