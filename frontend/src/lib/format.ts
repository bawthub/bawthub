/** Number labels shared across the app. A value that rounds up to the next unit moves to it: never "1000.0k" or "1m 60s". */

/** "512 B", "2.0 KB", "1.5 MB": file sizes on this install, in 1024s. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes / 1024, unit = 0;
  while (unit < 2 && Number(value.toFixed(1)) >= 1024) { value /= 1024; unit += 1; }
  return `${value.toFixed(1)} ${["KB", "MB", "GB"][unit]}`;
}

/** "850 KB", "91 MB", "23.5 GB": download progress, in 1000s as model publishers list them. */
export function formatDownloadBytes(bytes: number): string {
  if (bytes >= 999.5e6) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 999.5e3) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(0, Math.round(bytes / 1e3))} KB`;
}

/**
 * "850", "88.9k", "1.20M". `k` and `m` set the decimals in thousands and
 * millions; from `whole` upwards (of the unit) they are dropped.
 */
export function formatTokens(tokens: number, { k = 1, m = 2, whole = Infinity } = {}): string {
  const scale = (value: number, digits: number) => {
    const text = value.toFixed(digits);
    return Number(text) >= whole ? value.toFixed(0) : text;
  };
  if (!Number.isFinite(tokens)) return "—";
  if (tokens < 1000) return String(Math.round(tokens));
  const thousands = scale(tokens / 1000, k);
  return Number(thousands) < 1000 ? `${thousands}k` : `${scale(tokens / 1_000_000, m)}M`;
}

/** A running clock: "0:47", "60:05"; with `hours`, "1:00:05". */
export function formatClock(seconds: number, { hours = false } = {}): string {
  const total = Math.max(0, Math.floor(seconds));
  const pad = (value: number) => String(value).padStart(2, "0");
  if (hours && total >= 3600) return `${Math.floor(total / 3600)}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  return `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

/** "42s", "2m", "2m 5s". */
export function formatSeconds(seconds: number): string {
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const rest = total % 60;
  return rest ? `${Math.floor(total / 60)}m ${rest}s` : `${Math.floor(total / 60)}m`;
}

/** "42m", "3h 5m": time spent on a task. */
export function formatWorkTime(ms: number | null): string {
  if (ms === null) return "Unavailable";
  const minutes = Math.round(ms / 60_000);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** "$52.60", "$0.004": small amounts keep a digit that says something. */
export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `$${value.toLocaleString(undefined, { minimumFractionDigits: value > 0 && value < 0.01 ? 3 : 2, maximumFractionDigits: value > 0 && value < 0.01 ? 4 : 2 })}`;
}
