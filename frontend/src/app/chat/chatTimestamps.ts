"use client";

/**
 * Timestamp helpers used by ChatUI's history reconciliation AND by the
 * MessageItem footer (via MessageList.tsx).  Lives in its own module
 * because exporting a non-component function from a Fast-Refresh-eligible
 * file disables Fast Refresh for that file and forces a full page reload
 * on every change — the exact bug TASK-232's first pass introduced.
 */

export function messageTimestampToEpochSeconds(value?: string | number): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number") {
    return value > 10_000_000_000 ? value / 1000 : value;
  }
  const trimmed = value.trim();
  const normalized =
    /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/.test(trimmed)
      ? `${trimmed.replace(" ", "T")}Z`
      : trimmed;
  const numeric = Number(normalized);
  if (Number.isFinite(numeric)) {
    // Heuristic: values above year 2286 in seconds are likely milliseconds.
    return numeric > 10_000_000_000 ? numeric / 1000 : numeric;
  }
  const parsed = Date.parse(normalized);
  if (Number.isNaN(parsed)) return null;
  return parsed / 1000;
}

export function formatMessageTimestamp(
  value?: string | number,
  options?: { includeSeconds?: boolean; includeMilliseconds?: boolean },
): { short: string; full: string; withDay: string; compact: string } | null {
  const seconds = messageTimestampToEpochSeconds(value);
  if (seconds === null) return null;

  const date = new Date(seconds * 1000);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const includeMilliseconds = options?.includeMilliseconds === true;
  const includeSeconds = includeMilliseconds || options?.includeSeconds === true;

  // Short form for inline display — compact enough to never wrap on mobile.
  // Same-day: "10:54 PM", "10:54:31 PM", or "10:54:31.123 PM".
  let short = date.toLocaleString(
    undefined,
    sameDay
      ? { hour: "numeric", minute: "2-digit", ...(includeSeconds ? { second: "2-digit" } : {}) }
      : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...(includeSeconds ? { second: "2-digit" } : {}) }
  );

  // Full form (with :SS.mmm + timezone) lives in the tooltip for debugging message ordering.
  const base = date.toLocaleString(
    undefined,
    sameDay
      ? { hour: "numeric", minute: "2-digit", timeZoneName: "short" }
      : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }
  );
  const ss = String(date.getSeconds()).padStart(2, "0");
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  if (includeMilliseconds) {
    short = short.replace(/(\d{2})\s+(AM|PM)/i, `$1.${ms} $2`);
  }
  const full = base.replace(/(\d{2})\s+(AM|PM)/i, `$1:${ss}.${ms} $2`);

  // Day + time for footers with room (TASK-3613): "Sat, Dec 19, 10:15 PM".
  const day = date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", ...(includeSeconds ? { second: "2-digit" } : {}) });
  const withDay = `${day}, ${includeMilliseconds ? time.replace(/(\d{2})\s+(AM|PM)/i, `$1.${ms} $2`) : time}`;

  // Narrow footers (TASK-3613): numeric day + time, "12/19 10:15 PM".
  const compact = `${date.toLocaleDateString(undefined, { month: "numeric", day: "numeric" })} ${time}`;

  return { short, full, withDay, compact };
}

/** Compact turn duration — the single formatter for chat footers and the task
 *  timeline: "840ms", "4.2s", "38s", "2m 05s", "1h 12m". Blank for unknown. */
export function formatDuration(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 9.95) return `${seconds.toFixed(1)}s`;
  if (seconds < 59.5) return `${Math.round(seconds)}s`;
  const totalSeconds = Math.round(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m ${String(totalSeconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}
