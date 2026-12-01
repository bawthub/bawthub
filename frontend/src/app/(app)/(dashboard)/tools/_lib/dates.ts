const ISO_WITHOUT_TIMEZONE_RE = /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/;

function normalizeTimestampString(value: string): string {
  const trimmed = value.trim();
  if (ISO_WITHOUT_TIMEZONE_RE.test(trimmed)) {
    return `${trimmed.replace(" ", "T")}Z`;
  }
  return trimmed;
}

export function toEpochMs(value: unknown): number | null {
  // The Better Auth client parses ISO date fields into Date objects.
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value > 1e12 ? value : value * 1000;
  }

  if (typeof value === "string") {
    const trimmed = normalizeTimestampString(value);
    if (!trimmed) return null;

    const numeric = Number(trimmed);
    if (Number.isFinite(numeric)) {
      return numeric > 1e12 ? numeric : numeric * 1000;
    }

    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }

  return null;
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
